# ReelBox

ReelBox is a personal library for saving Instagram Reel links, adding notes and tags, and organizing them into collections. It is a static, local-first web app: no account, backend, or third-party API is involved.

## Technology

- HTML5, CSS3, and vanilla JavaScript
- IndexedDB for Reels and collections
- Native browser APIs for JSON import/export and storage persistence requests

## Run locally

You can open `index.html` directly in a modern browser. For the most consistent IndexedDB behavior, run a simple static server from this folder, for example:

```sh
python -m http.server 8000
```

Then open `http://localhost:8000`. No package install, build step, or Node.js is required.

## Deploy

Deploy this folder as a static site to GitHub Pages, Netlify, Vercel, or another static host. Publish `index.html`, `style.css`, `app.js`, and this README; there is no server-side component or build command.

## Your library and privacy

ReelBox stores its `ReelBoxDB` IndexedDB database in the browser on your device. Reels, notes, tags, and collections are not sent to the hosting provider or any third-party service. The only external navigation is the Instagram page opened when you choose **Open Reel**. ReelBox does not download, host, or retrieve video content, thumbnails, or metadata.

The app requests persistent browser storage when the browser supports it, but a browser may decline that request. Browser-local storage is not a permanent backup: clearing site or browser data can remove it, and using another browser, browser profile, or device will not automatically show the same library.

## Export and import

- Choose **Export library** to download a JSON backup containing your Reels and collections.
- Choose **Import** and select a ReelBox JSON export to merge it into the current library.
- Import validates the file, maps collections by name, skips duplicate Reel URLs, and does not overwrite or delete existing records.

Keep exported files somewhere safe if you want a portable backup. Imported data remains local to the browser unless you manually move the exported file.
