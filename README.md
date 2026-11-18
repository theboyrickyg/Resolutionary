# Resolutionary

Windows desktop app by **Endurance Arts** that turns any image into a 300 DPI image.

Image → PDF → 300 DPI PNG/JPG. The PDF goes to the Recycle Bin. Nothing is saved until you click Download or Save image.

## Features
- Multi-file converting (click or drag & drop)
- PDF page size: A4, US Letter (no border) or original pixels
- Reduce file size (target MB) and/or reduce dimensions (px)
- Download PNG / JPG (to Downloads, then opens the folder)
- Save image (choose the folder; remembers the last one)
- Clear uploads

## Getting the installer
Every push to `main` builds the installer on GitHub. Open **Actions → Build Windows installer**, click the latest run and download the zip under **Artifacts**.
You can also start a build by hand: **Actions → Build Windows installer → Run workflow**.

## Files
- `main.js` – app window, PDF creation, saving files
- `preload.js` – bridge between the window and the app
- `src/` – the screen (index.html), the logic (app.js), pdf.js renderer (vendor/)
- `build/` – app icon (icon.ico, icon.png, icon-1024.png)
