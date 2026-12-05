"use strict";

const DB_NAME = "ReelBoxDB";
const DB_VERSION = 1;
const DEFAULT_COLLECTION_NAME = "Uncategorized";
const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
const IDB_ERROR = "Your browser couldn't save this change. Check that site storage is available and try again.";
const DATE_FORMATTER = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });

const dom = {
  collectionNav: document.querySelector("#collection-nav"),
  collectionForm: document.querySelector("#collection-form"),
  collectionName: document.querySelector("#collection-name"),
  reelCollection: document.querySelector("#reel-collection"),
  reelForm: document.querySelector("#reel-form"),
  reelUrl: document.querySelector("#reel-url"),
  reelTitle: document.querySelector("#reel-title"),
  reelTags: document.querySelector("#reel-tags"),
  reelNotes: document.querySelector("#reel-notes"),
  saveButton: document.querySelector("#save-button"),
  saveButtonLabel: document.querySelector("#save-button span"),
  cancelEdit: document.querySelector("#cancel-edit"),
  formHint: document.querySelector("#form-hint"),
  searchInput: document.querySelector("#search-input"),
  clearSearch: document.querySelector("#clear-search"),
  totalCount: document.querySelector("#total-count"),
  resultCount: document.querySelector("#result-count"),
  reelGrid: document.querySelector("#reel-grid"),
  emptyState: document.querySelector("#empty-state"),
  emptyTitle: document.querySelector("#empty-title"),
  emptyDescription: document.querySelector("#empty-description"),
  emptyAddButton: document.querySelector("#empty-add-button"),
  loadError: document.querySelector("#load-error"),
  loadErrorMessage: document.querySelector("#load-error-message"),
  exportButton: document.querySelector("#export-button"),
  importButton: document.querySelector("#import-button"),
  importFile: document.querySelector("#import-file"),
  toastRegion: document.querySelector("#toast-region")
};

const state = {
  db: null,
  reels: [],
  collections: [],
  activeCollectionId: null,
  editingId: null,
  ready: false,
  toastTimerIds: new Set()
};

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
  });
}

function transactionResult(transaction, operation) {
  const completed = new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction was aborted."));
    transaction.onerror = () => reject(transaction.error || new Error("IndexedDB transaction failed."));
  });
  return Promise.resolve()
    .then(operation)
    .then(async (result) => {
      await completed;
      return result;
    }, async (error) => {
      try {
        await completed;
      } catch {
        // Keep the original request error for the caller.
      }
      throw error;
    });
}

function openDatabase() {
  if (!("indexedDB" in window)) {
    return Promise.reject(new Error("IndexedDB is not available in this browser."));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      let reels;
      if (!database.objectStoreNames.contains("reels")) {
        reels = database.createObjectStore("reels", { keyPath: "id" });
      } else {
        reels = request.transaction.objectStore("reels");
      }
      if (!reels.indexNames.contains("url")) {
        reels.createIndex("url", "url", { unique: true });
      }
      if (!database.objectStoreNames.contains("collections")) {
        database.createObjectStore("collections", { keyPath: "id" });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error || new Error("Could not open the local library."));
    request.onblocked = () => reject(new Error("Close other ReelBox tabs before updating the local library."));
  });
}

function getAllFromStore(storeName) {
  const transaction = state.db.transaction(storeName, "readonly");
  return transactionResult(transaction, () => requestResult(transaction.objectStore(storeName).getAll()));
}

function addReel(record) {
  const transaction = state.db.transaction("reels", "readwrite");
  return transactionResult(transaction, () => requestResult(transaction.objectStore("reels").add(record)));
}

function updateReel(record) {
  const transaction = state.db.transaction("reels", "readwrite");
  return transactionResult(transaction, () => requestResult(transaction.objectStore("reels").put(record)));
}

function deleteReel(id) {
  const transaction = state.db.transaction("reels", "readwrite");
  return transactionResult(transaction, () => requestResult(transaction.objectStore("reels").delete(id)));
}

function addCollection(record) {
  const transaction = state.db.transaction("collections", "readwrite");
  return transactionResult(transaction, () => requestResult(transaction.objectStore("collections").add(record)));
}

function createId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return `reelbox-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function canonicalizeReelUrl(value) {
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase();
  const isInstagramHost = hostname === "instagram.com"
    || hostname === "www.instagram.com"
    || hostname === "m.instagram.com";
  if (!isInstagramHost || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    return null;
  }
  const match = parsed.pathname.match(/^\/reel\/([A-Za-z0-9_-]+)\/?$/);
  if (!match) {
    return null;
  }
  return `https://www.instagram.com/reel/${match[1]}/`;
}

function normalizeText(value, maxLength) {
  if (typeof value !== "string" || value.length > maxLength) {
    throw new Error("The imported library contains text that is too long or invalid.");
  }
  return value.trim();
}

function normalizeTags(values) {
  if (!Array.isArray(values) || values.length > 30) {
    throw new Error("The imported library contains invalid tags.");
  }
  return values.map((tag) => normalizeText(tag, 40)).filter(Boolean);
}

function validDate(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;
}

function showToast(message, type) {
  const toast = document.createElement("div");
  toast.className = `toast${type ? ` ${type}` : ""}`;
  toast.setAttribute("role", type === "error" ? "alert" : "status");
  toast.textContent = message;
  dom.toastRegion.append(toast);
  const timerId = window.setTimeout(() => {
    toast.remove();
    state.toastTimerIds.delete(timerId);
  }, 4200);
  state.toastTimerIds.add(timerId);
}

function collectionNameById(id) {
  const collection = state.collections.find((item) => item.id === id);
  return collection ? collection.name : DEFAULT_COLLECTION_NAME;
}

function collectionCounts() {
  const counts = new Map(state.collections.map((collection) => [collection.id, 0]));
  for (const reel of state.reels) {
    counts.set(reel.collectionId, (counts.get(reel.collectionId) || 0) + 1);
  }
  return counts;
}

function createCollectionIcon(isAll) {
  const wrapper = document.createElement("span");
  wrapper.className = "collection-symbol";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("fill", "none");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", isAll
    ? "M4 5.5h12M4 10h12M4 14.5h12"
    : "M3.5 6.5A1.5 1.5 0 0 1 5 5h3l1.5 1.5H15A1.5 1.5 0 0 1 16.5 8v6A1.5 1.5 0 0 1 15 15.5H5A1.5 1.5 0 0 1 3.5 14V6.5Z");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.5");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  wrapper.append(svg);
  return wrapper;
}

function renderCollections() {
  const counts = collectionCounts();
  const fragment = document.createDocumentFragment();
  const items = [{ id: null, name: "All Reels", count: state.reels.length }, ...state.collections.map((item) => ({
    id: item.id,
    name: item.name,
    count: counts.get(item.id) || 0
  }))];

  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "collection-link";
    button.setAttribute("aria-pressed", String(item.id === state.activeCollectionId));
    button.dataset.collectionId = item.id === null ? "" : item.id;
    button.append(createCollectionIcon(item.id === null));
    const name = document.createElement("span");
    name.className = "collection-name";
    name.textContent = item.name;
    const count = document.createElement("span");
    count.className = "collection-count";
    count.textContent = String(item.count);
    button.append(name, count);
    fragment.append(button);
  }
  dom.collectionNav.replaceChildren(fragment);

  const selected = dom.reelCollection.value;
  const options = document.createDocumentFragment();
  for (const collection of state.collections) {
    const option = document.createElement("option");
    option.value = collection.id;
    option.textContent = collection.name;
    options.append(option);
  }
  dom.reelCollection.replaceChildren(options);
  if (state.collections.some((item) => item.id === selected)) {
    dom.reelCollection.value = selected;
  }
}

function formatDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return "Date unavailable";
  }
  return DATE_FORMATTER.format(date);
}

function makeCardButton(label, className, svgPath) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `button button-quiet ${className}`;
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 20 20");
  icon.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", svgPath);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.6");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  icon.append(path);
  const text = document.createElement("span");
  text.textContent = label;
  button.append(icon, text);
  return button;
}

function buildReelCard(reel) {
  const card = document.createElement("article");
  card.className = "reel-card";
  const top = document.createElement("div");
  top.className = "card-top";
  const title = document.createElement("h3");
  title.className = "card-title";
  title.textContent = reel.title || "Untitled Reel";
  const collection = document.createElement("span");
  collection.className = "collection-badge";
  collection.textContent = collectionNameById(reel.collectionId);
  top.append(title, collection);

  const url = document.createElement("p");
  url.className = "card-url";
  url.textContent = reel.url;
  const meta = document.createElement("p");
  meta.className = "card-meta";
  const date = document.createElement("span");
  date.textContent = `Saved ${formatDate(reel.createdAt)}`;
  meta.append(date);

  card.append(top, url, meta);
  if (reel.notes) {
    const notes = document.createElement("p");
    notes.className = "card-notes";
    notes.textContent = reel.notes;
    card.append(notes);
  }
  if (reel.tags.length) {
    const tags = document.createElement("div");
    tags.className = "tag-list";
    for (const value of reel.tags) {
      const tag = document.createElement("span");
      tag.className = "tag-chip";
      tag.textContent = value;
      tags.append(tag);
    }
    card.append(tags);
  }

  const actions = document.createElement("div");
  actions.className = "card-actions";
  const open = makeCardButton("Open Reel", "open-button", "M11 4h5v5M16 4l-7 7M14 11v4.5a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-8a.5.5 0 0 1 .5-.5H10");
  open.addEventListener("click", () => {
    window.open(reel.url, "_blank", "noopener,noreferrer");
  });
  const edit = makeCardButton("Edit", "edit-button", "M11.5 5.5 14.5 8.5M4 16l3.5-.8L16 6.7a1.4 1.4 0 0 0-2-2l-8.5 8.5L4 16ZM11 16h5");
  edit.addEventListener("click", () => startEditing(reel));
  const remove = makeCardButton("Delete", "delete-button", "M5 6h10M8 6V4.5h4V6m2-0 0 9.5H6V6m2 2v5m4-5v5");
  remove.addEventListener("click", () => onDeleteReel(reel));
  actions.append(open, edit, remove);
  card.append(actions);
  return card;
}

function renderReels() {
  const query = dom.searchInput.value.trim().toLocaleLowerCase();
  const filtered = state.reels.filter((reel) => {
    if (state.activeCollectionId && reel.collectionId !== state.activeCollectionId) {
      return false;
    }
    if (!query) {
      return true;
    }
    const searchable = [reel.title, reel.url, reel.notes, ...reel.tags].join(" ").toLocaleLowerCase();
    return searchable.includes(query);
  });
  const fragment = document.createDocumentFragment();
  for (const reel of filtered) {
    fragment.append(buildReelCard(reel));
  }
  dom.reelGrid.replaceChildren(fragment);
  dom.reelGrid.setAttribute("aria-busy", "false");
  dom.resultCount.textContent = `${filtered.length} ${filtered.length === 1 ? "Reel" : "Reels"}`;
  dom.totalCount.textContent = String(state.reels.length);
  dom.clearSearch.hidden = !dom.searchInput.value;

  const hasNoRecords = state.reels.length === 0;
  const hasNoMatches = !hasNoRecords && filtered.length === 0;
  dom.emptyState.hidden = !hasNoRecords && !hasNoMatches;
  if (hasNoRecords) {
    dom.emptyTitle.textContent = "Your Reel library is empty.";
    dom.emptyDescription.textContent = "Save your first Reel to start building your personal collection.";
    dom.emptyAddButton.hidden = false;
  } else if (hasNoMatches) {
    dom.emptyTitle.textContent = "No Reels found.";
    dom.emptyDescription.textContent = "Try another search or choose a different collection.";
    dom.emptyAddButton.hidden = true;
  }
}

function render() {
  renderCollections();
  renderReels();
}

function setFormEnabled(enabled) {
  for (const control of dom.reelForm.querySelectorAll("input, select, button")) {
    if (control !== dom.cancelEdit) {
      control.disabled = !enabled;
    }
  }
  dom.collectionName.disabled = !enabled;
  dom.collectionForm.querySelector("button").disabled = !enabled;
  dom.exportButton.disabled = !enabled;
  dom.importButton.disabled = !enabled;
  dom.searchInput.disabled = !enabled;
}

function clearEditState() {
  state.editingId = null;
  dom.reelForm.reset();
  dom.saveButtonLabel.textContent = "Save Reel";
  dom.cancelEdit.hidden = true;
  dom.formHint.textContent = "Only the link is required. Your data stays private.";
  if (state.collections.length) {
    const uncategorized = state.collections.find((item) => item.name.toLocaleLowerCase() === DEFAULT_COLLECTION_NAME.toLocaleLowerCase());
    dom.reelCollection.value = uncategorized ? uncategorized.id : state.collections[0].id;
  }
}

function startEditing(reel) {
  state.editingId = reel.id;
  dom.reelUrl.value = reel.url;
  dom.reelTitle.value = reel.title;
  dom.reelTags.value = reel.tags.join(", ");
  dom.reelNotes.value = reel.notes;
  dom.reelCollection.value = reel.collectionId;
  dom.saveButtonLabel.textContent = "Save changes";
  dom.cancelEdit.hidden = false;
  dom.formHint.textContent = "Editing this Reel. Your original save date will be kept.";
  document.querySelector("#add-heading").scrollIntoView({ behavior: "smooth", block: "start" });
  dom.reelUrl.focus({ preventScroll: true });
}

function parseTags(value) {
  return [...new Set(value.split(",").map((tag) => tag.trim()).filter(Boolean))].slice(0, 30);
}

async function onSaveReel(event) {
  event.preventDefault();
  const canonicalUrl = canonicalizeReelUrl(dom.reelUrl.value);
  if (!canonicalUrl) {
    dom.reelUrl.setCustomValidity("Enter a valid Instagram Reel link, such as instagram.com/reel/ABC123/.");
    dom.reelUrl.reportValidity();
    dom.reelUrl.setCustomValidity("");
    showToast("That doesn't look like a valid Instagram Reel link.", "error");
    return;
  }
  const existing = state.reels.find((item) => item.url === canonicalUrl && item.id !== state.editingId);
  if (existing) {
    showToast("This Reel is already in your library.", "info");
    return;
  }
  const now = new Date().toISOString();
  const previous = state.reels.find((item) => item.id === state.editingId);
  const record = {
    id: previous ? previous.id : createId(),
    url: canonicalUrl,
    title: dom.reelTitle.value.trim(),
    notes: dom.reelNotes.value.trim(),
    tags: parseTags(dom.reelTags.value),
    collectionId: dom.reelCollection.value || (state.collections[0] && state.collections[0].id),
    createdAt: previous ? previous.createdAt : now,
    updatedAt: now
  };
  try {
    if (previous) {
      await updateReel(record);
      state.reels = state.reels.map((item) => item.id === record.id ? record : item);
      showToast("Your Reel was updated.");
    } else {
      await addReel(record);
      state.reels.push(record);
      showToast("Reel saved to your library.");
    }
    clearEditState();
    render();
  } catch (error) {
    if (error && error.name === "ConstraintError") {
      showToast("This Reel is already in your library.", "info");
      return;
    }
    console.error("Could not save Reel:", error);
    showToast(IDB_ERROR, "error");
  }
}

async function onDeleteReel(reel) {
  const label = reel.title || "this Reel";
  if (!window.confirm(`Delete "${label}" from your library? This can't be undone.`)) {
    return;
  }
  try {
    await deleteReel(reel.id);
    state.reels = state.reels.filter((item) => item.id !== reel.id);
    if (state.editingId === reel.id) {
      clearEditState();
    }
    render();
    showToast("Reel deleted.");
  } catch (error) {
    console.error("Could not delete Reel:", error);
    showToast("This Reel couldn't be deleted. Please try again.", "error");
  }
}

async function onCreateCollection(event) {
  event.preventDefault();
  const name = dom.collectionName.value.trim();
  if (!name) {
    showToast("Enter a name for your collection.", "error");
    return;
  }
  if (state.collections.some((item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    showToast("A collection with that name already exists.", "info");
    return;
  }
  const collection = { id: createId(), name, createdAt: new Date().toISOString() };
  try {
    await addCollection(collection);
    state.collections.push(collection);
    dom.collectionName.value = "";
    render();
    dom.reelCollection.value = collection.id;
    showToast(`Collection "${name}" created.`);
  } catch (error) {
    console.error("Could not create collection:", error);
    showToast("The collection couldn't be created. Please try again.", "error");
  }
}

function exportLibrary() {
  const payload = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    collections: state.collections,
    reels: state.reels
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `reelbox-library-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("Your library export is ready.");
}

function validateImport(data) {
  if (!data || typeof data !== "object" || Array.isArray(data) || data.schemaVersion !== 1) {
    throw new Error("This file isn't a supported ReelBox library export.");
  }
  if (!Array.isArray(data.collections) || !Array.isArray(data.reels)
      || data.collections.length > 500 || data.reels.length > 50000) {
    throw new Error("The import file has an invalid or unsupported structure.");
  }
  const importedCollections = [];
  const collectionIds = new Set();
  const collectionNames = new Set();
  for (const item of data.collections) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id.trim()) {
      throw new Error("The import file contains an invalid collection.");
    }
    const name = normalizeText(item.name, 40);
    const createdAt = validDate(item.createdAt);
    const foldedName = name.toLocaleLowerCase();
    if (!name || !createdAt || collectionIds.has(item.id) || collectionNames.has(foldedName)) {
      throw new Error("The import file contains a duplicate or invalid collection.");
    }
    collectionIds.add(item.id);
    collectionNames.add(foldedName);
    importedCollections.push({ id: item.id, name, createdAt });
  }
  const importedReels = [];
  const importedUrls = new Set();
  const importedIds = new Set();
  for (const item of data.reels) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id.trim()
        || typeof item.collectionId !== "string" || !collectionIds.has(item.collectionId)) {
      throw new Error("The import file contains an invalid Reel or collection reference.");
    }
    const url = typeof item.url === "string" ? canonicalizeReelUrl(item.url) : null;
    const createdAt = validDate(item.createdAt);
    const updatedAt = validDate(item.updatedAt);
    if (!url || !createdAt || !updatedAt || importedIds.has(item.id) || importedUrls.has(url)) {
      throw new Error("The import file contains a duplicate Reel or invalid link/date.");
    }
    importedIds.add(item.id);
    importedUrls.add(url);
    importedReels.push({
      id: item.id,
      url,
      title: normalizeText(item.title, 120),
      notes: normalizeText(item.notes, 500),
      tags: normalizeTags(item.tags),
      collectionId: item.collectionId,
      createdAt,
      updatedAt
    });
  }
  return { collections: importedCollections, reels: importedReels };
}

async function importLibraryData(data) {
  const imported = validateImport(data);
  const existingUrls = new Set(state.reels.map((reel) => reel.url));
  const collectionByName = new Map(state.collections.map((item) => [item.name.toLocaleLowerCase(), item]));
  const sourceToTarget = new Map();
  const newCollections = [];

  for (const source of imported.collections) {
    const foldedName = source.name.toLocaleLowerCase();
    let target = collectionByName.get(foldedName);
    if (!target) {
      target = { id: createId(), name: source.name, createdAt: source.createdAt };
      collectionByName.set(foldedName, target);
      newCollections.push(target);
    }
    sourceToTarget.set(source.id, target.id);
  }

  const uncategorized = collectionByName.get(DEFAULT_COLLECTION_NAME.toLocaleLowerCase());
  if (!uncategorized) {
    throw new Error("The local Uncategorized collection is missing. Reload ReelBox and try again.");
  }
  const reelsToAdd = [];
  for (const reel of imported.reels) {
    if (existingUrls.has(reel.url)) {
      continue;
    }
    existingUrls.add(reel.url);
    reelsToAdd.push({
      ...reel,
      id: createId(),
      collectionId: sourceToTarget.get(reel.collectionId) || uncategorized.id
    });
  }

  const transaction = state.db.transaction(["collections", "reels"], "readwrite");
  await transactionResult(transaction, () => {
    const requests = [];
    for (const collection of newCollections) {
      requests.push(requestResult(transaction.objectStore("collections").add(collection)));
    }
    for (const reel of reelsToAdd) {
      requests.push(requestResult(transaction.objectStore("reels").add(reel)));
    }
    return Promise.all(requests);
  });
  state.collections = state.collections.concat(newCollections);
  state.reels = state.reels.concat(reelsToAdd);
  return {
    reelsAdded: reelsToAdd.length,
    reelsSkipped: imported.reels.length - reelsToAdd.length,
    collectionsAdded: newCollections.length
  };
}

async function onImportSelected() {
  const file = dom.importFile.files && dom.importFile.files[0];
  if (!file) {
    return;
  }
  dom.importFile.value = "";
  if (file.size > MAX_IMPORT_BYTES) {
    showToast("That file is too large to import (maximum 25 MB).", "error");
    return;
  }
  try {
    const data = JSON.parse(await file.text());
    const checked = validateImport(data);
    const duplicateCount = checked.reels.filter((reel) => state.reels.some((saved) => saved.url === reel.url)).length;
    const willAdd = checked.reels.length - duplicateCount;
    const approved = window.confirm(
      `Merge this library with your current one?\n\n${checked.reels.length} Reels (${willAdd} new, ${duplicateCount} already saved) and ${checked.collections.length} collections will be checked. Existing data will not be deleted or overwritten.`
    );
    if (!approved) {
      return;
    }
    const result = await importLibraryData(data);
    render();
    showToast(`Import complete: ${result.reelsAdded} Reels added, ${result.reelsSkipped} duplicates skipped, ${result.collectionsAdded} collections added.`);
  } catch (error) {
    console.error("Could not import library:", error);
    showToast(error instanceof SyntaxError ? "That file isn't valid JSON." : error.message || "The library couldn't be imported.", "error");
  }
}

function setActiveCollection(id) {
  state.activeCollectionId = id || null;
  renderCollections();
  renderReels();
}

function setListeners() {
  dom.reelForm.addEventListener("submit", onSaveReel);
  dom.cancelEdit.addEventListener("click", () => {
    clearEditState();
    dom.reelUrl.focus();
  });
  dom.collectionForm.addEventListener("submit", onCreateCollection);
  dom.collectionNav.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-collection-id]");
    if (button) {
      setActiveCollection(button.dataset.collectionId);
    }
  });
  dom.searchInput.addEventListener("input", renderReels);
  dom.clearSearch.addEventListener("click", () => {
    dom.searchInput.value = "";
    renderReels();
    dom.searchInput.focus();
  });
  dom.emptyAddButton.addEventListener("click", () => {
    dom.reelUrl.focus();
    dom.reelUrl.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  dom.exportButton.addEventListener("click", exportLibrary);
  dom.importButton.addEventListener("click", () => dom.importFile.click());
  dom.importFile.addEventListener("change", onImportSelected);
}

async function initialize() {
  setListeners();
  try {
    state.db = await openDatabase();
    const [reels, collections] = await Promise.all([
      getAllFromStore("reels"),
      getAllFromStore("collections")
    ]);
    state.reels = reels;
    state.collections = collections;
    if (!state.collections.some((item) => item.name.toLocaleLowerCase() === DEFAULT_COLLECTION_NAME.toLocaleLowerCase())) {
      const uncategorized = { id: createId(), name: DEFAULT_COLLECTION_NAME, createdAt: new Date().toISOString() };
      await addCollection(uncategorized);
      state.collections.push(uncategorized);
    }
    state.ready = true;
    setFormEnabled(true);
    render();
    if (navigator.storage && typeof navigator.storage.persist === "function") {
      navigator.storage.persist().catch((error) => {
        console.warn("Could not request persistent browser storage:", error);
        showToast("Your browser couldn't confirm storage persistence. Export a backup to keep a copy.", "info");
      });
    }
  } catch (error) {
    console.error("Could not initialize ReelBox:", error);
    dom.reelGrid.setAttribute("aria-busy", "false");
    dom.reelGrid.hidden = true;
    dom.loadError.hidden = false;
    dom.loadErrorMessage.textContent = error.message || "Check that your browser allows local storage for this page, then reload.";
    showToast("ReelBox couldn't open its local library.", "error");
  }
}

initialize();
