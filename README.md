# Resolutionary

Windows desktop app by **Endurance Arts** that turns any image into a 300 DPI image.

Every image is resized straight to 300 DPI at the biggest size that fits 2588 × 3508 px (8.625 × 11.69 in) — big enough for A4, US Letter and KDP 8.5 × 11 with bleed. Nothing is saved until you click Download image.

## Features
- Multi-file converting (click or drag & drop)
- Step 1 Convert / Step 2 Tools panel, greyed out until each step is ready
- Tools: reduce image file size (target MB), reduce image dimensions (px), select download format (.PNG / .JPG / .PDF)
- Download image (starts in Downloads, remembers the last folder, then shows the file)
- Clear uploads

## Getting the installer
Every push to `main` builds the installer on GitHub. Open **Actions → Build Windows installer**, click the latest run and download the zip under **Artifacts**.
You can also start a build by hand: **Actions → Build Windows installer → Run workflow**.

## Files
- `main.js` – app window, opening special image types, PDF output, saving files
- `preload.js` – bridge between the window and the app
- `src/` – the screen (index.html) and the logic (app.js)
- `build/` – app icon (icon.ico, icon.png, icon-1024.png)
