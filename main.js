const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { PDFDocument, rgb } = require('pdf-lib');

const MM = 72 / 25.4;
const PAGE_SIZES = {
  a4: [210 * MM, 297 * MM],
  letter: [612, 792],
};

let win;

// The PDF is only a temporary step, so it's written to the temp folder and then binned.
function workDir() {
  const dir = path.join(app.getPath('temp'), 'Resolutionary');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function uniquePath(dir, base, ext) {
  let p = path.join(dir, base + ext);
  let n = 2;
  while (fs.existsSync(p)) p = path.join(dir, `${base} (${n++})${ext}`);
  return p;
}

function createWindow() {
  win = new BrowserWindow({
    width: 940,
    height: 820,
    minWidth: 720,
    minHeight: 620,
    backgroundColor: '#0f1724',
    title: 'Resolutionary',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());

// --- Choose an image -------------------------------------------------------
ipcMain.handle('pick-image', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose images',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'avif', 'ico'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return [];
  return r.filePaths;
});

ipcMain.handle('read-file', async (_e, p) => {
  const buf = fs.readFileSync(p);
  return { name: path.basename(p), bytes: new Uint8Array(buf) };
});

// --- Step 1: save the image as a PDF ---------------------------------------
// imgBytes are already re-encoded by the renderer (EXIF rotation applied).
ipcMain.handle('make-pdf', async (_e, { srcName, imgBytes, mime, widthPx, heightPx, pageMode }) => {
  const doc = await PDFDocument.create();
  const img = mime === 'image/jpeg' ? await doc.embedJpg(imgBytes) : await doc.embedPng(imgBytes);

  let pageW, pageH, drawW, drawH, x, y;
  if (pageMode === 'original') {
    // Page sized so that rendering at 300 DPI gives back exactly the original pixels.
    pageW = drawW = (widthPx * 72) / 300;
    pageH = drawH = (heightPx * 72) / 300;
    x = 0; y = 0;
  } else {
    // Fit inside A4/Letter but make the page the SAME SHAPE as the image,
    // so there is no white border. Size is snapped to whole 300 DPI pixels
    // so the render has no stray edge line.
    let [w, h] = PAGE_SIZES[pageMode] || PAGE_SIZES.a4;
    if (widthPx > heightPx) [w, h] = [h, w]; // landscape for wide images
    const s = Math.min(w / widthPx, h / heightPx);
    const outW = Math.max(1, Math.floor((widthPx * s * 300) / 72));
    const outH = Math.max(1, Math.floor((heightPx * s * 300) / 72));
    pageW = drawW = (outW * 72) / 300;
    pageH = drawH = (outH * 72) / 300;
    x = 0; y = 0;
  }

  const page = doc.addPage([pageW, pageH]);
  page.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: rgb(1, 1, 1) });
  page.drawImage(img, { x, y, width: drawW, height: drawH });
  doc.setTitle(srcName);
  doc.setCreator('Resolutionary');

  const base = path.parse(srcName).name;
  const pdfPath = uniquePath(workDir(), base, '.pdf');
  const pdfBytes = await doc.save();
  fs.writeFileSync(pdfPath, pdfBytes);
  return { pdfPath, pdfBytes };
});

// --- Step 3: bin the PDF ---------------------------------------------------
ipcMain.handle('recycle', async (_e, p) => {
  await shell.trashItem(p);
  return true;
});

// --- Download: nothing is saved until the user clicks a download button ---
// files = [{ fileName, bytes }]. Saves to Downloads, then opens the folder.
ipcMain.handle('download', async (_e, files) => {
  const dir = app.getPath('downloads');
  const saved = [];
  for (const { fileName, bytes } of files) {
    const ext = path.extname(fileName);
    const outPath = uniquePath(dir, path.basename(fileName, ext), ext);
    fs.writeFileSync(outPath, Buffer.from(bytes));
    saved.push(outPath);
  }
  if (saved.length === 1) shell.showItemInFolder(saved[0]); // highlight the file
  else if (saved.length > 1) shell.openPath(dir);
  return saved;
});

// --- Save image: you choose where; the last folder used is remembered ------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function writeSettings(patch) {
  try { fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), ...patch }, null, 2)); } catch {}
}
function lastSaveDir() {
  const d = readSettings().lastSaveDir;
  return d && fs.existsSync(d) ? d : app.getPath('pictures');
}

// Step 1: ask where to save. names = base file names (no extension).
ipcMain.handle('save-choose', async (_e, names) => {
  const startDir = lastSaveDir();
  if (names.length === 1) {
    const r = await dialog.showSaveDialog(win, {
      title: 'Save image',
      defaultPath: path.join(startDir, names[0] + '.png'),
      filters: [
        { name: 'PNG image (best quality)', extensions: ['png'] },
        { name: 'JPG image (smaller file)', extensions: ['jpg', 'jpeg'] },
      ],
    });
    if (r.canceled || !r.filePath) return null;
    let filePath = r.filePath;
    let ext = path.extname(filePath).toLowerCase();
    if (!['.png', '.jpg', '.jpeg'].includes(ext)) { filePath += '.png'; ext = '.png'; }
    writeSettings({ lastSaveDir: path.dirname(filePath) });
    return { files: [filePath], kind: ext === '.png' ? 'png' : 'jpg' };
  }
  const pick = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'Save images',
    message: `Save ${names.length} images as:`,
    buttons: ['PNG (best quality)', 'JPG (smaller files)', 'Cancel'],
    cancelId: 2,
    defaultId: 0,
  });
  if (pick.response === 2) return null;
  const kind = pick.response === 0 ? 'png' : 'jpg';
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a folder to save the images in',
    defaultPath: startDir,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const dir = r.filePaths[0];
  writeSettings({ lastSaveDir: dir });
  return { files: names.map((n) => uniquePath(dir, n, '.' + kind)), kind };
});

// Step 2: write the bytes to the chosen paths.
ipcMain.handle('save-write', async (_e, items) => {
  for (const { filePath, bytes } of items) fs.writeFileSync(filePath, Buffer.from(bytes));
  return items.length;
});
