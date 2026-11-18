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

// Every image type Resolutionary can open. The first group is decoded by the
// built-in browser engine; SPECIAL ones are decoded here in Node (decode-special).
const IMAGE_EXTS = [
  'jpg', 'jpeg', 'jpe', 'jfif', 'pjpeg', 'pjp', 'png', 'apng', 'gif', 'bmp', 'dib',
  'webp', 'avif', 'ico', 'cur', 'svg', 'svgz',
  'tif', 'tiff', 'heic', 'heif', 'hif', 'psd', 'tga', 'icb', 'vda', 'vst',
];
const SPECIAL = {
  tif: 'tiff', tiff: 'tiff',
  heic: 'heic', heif: 'heic', hif: 'heic',
  psd: 'psd',
  tga: 'tga', icb: 'tga', vda: 'tga', vst: 'tga',
};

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
    width: 1100,
    height: 900,
    minWidth: 900,
    minHeight: 700,
    backgroundColor: '#070d1a',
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
      { name: 'Images', extensions: IMAGE_EXTS },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return [];
  return r.filePaths;
});

ipcMain.handle('special-kind', (_e, p) => SPECIAL[path.extname(p).slice(1).toLowerCase()] || null);

// Decode formats Chromium can't open itself. Returns raw RGBA pixels.
ipcMain.handle('decode-special', async (_e, p) => {
  const kind = SPECIAL[path.extname(p).slice(1).toLowerCase()];
  const buf = fs.readFileSync(p);
  if (kind === 'tiff') {
    const UTIF = require('utif2');
    const ifds = UTIF.decode(buf);
    const page = ifds.find((f) => f.width && f.height) || ifds[0];
    UTIF.decodeImage(buf, page, ifds);
    const rgba = UTIF.toRGBA8(page);
    return { width: page.width, height: page.height, data: new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.length) };
  }
  if (kind === 'heic') {
    const decode = require('heic-decode');
    const img = await decode({ buffer: buf });
    return { width: img.width, height: img.height, data: new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.length) };
  }
  if (kind === 'psd') {
    const agPsd = require('ag-psd');
    // No real canvas in Node: give ag-psd plain pixel buffers instead.
    agPsd.initializeCanvas(() => { throw new Error('canvas not available'); },
      (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }));
    const { readPsd } = agPsd;
    const psd = readPsd(buf, { useImageData: true, skipLayerImageData: true, skipThumbnail: true });
    if (!psd.imageData) throw new Error('This PSD has no flattened image saved inside it');
    const d = psd.imageData;
    return { width: d.width, height: d.height, data: new Uint8Array(d.data.buffer, d.data.byteOffset, d.data.length) };
  }
  if (kind === 'tga') {
    const TGA = require('tga-js');
    const t = new TGA();
    t.load(new Uint8Array(buf));
    const { width, height } = t.header;
    const out = t.getImageData({ width, height, data: new Uint8ClampedArray(width * height * 4) });
    return { width, height, data: new Uint8Array(out.data.buffer) };
  }
  throw new Error('Unsupported image type');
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

// --- A 300 DPI PDF of the finished image (for the .pdf download option) ----
ipcMain.handle('make-out-pdf', async (_e, { jpg, w, h, title }) => {
  const doc = await PDFDocument.create();
  const img = await doc.embedJpg(jpg);
  const pw = (w * 72) / 300, ph = (h * 72) / 300;
  const page = doc.addPage([pw, ph]);
  page.drawImage(img, { x: 0, y: 0, width: pw, height: ph });
  doc.setTitle(title);
  doc.setCreator('Resolutionary');
  return await doc.save();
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

// Step 1: ask where to save. names = base file names, kinds = ['png','jpg','pdf'].
// One image in one format -> normal Save box. Anything more -> choose a folder.
const KIND_FILTER = {
  png: { name: 'PNG image', extensions: ['png'] },
  jpg: { name: 'JPG image', extensions: ['jpg'] },
  pdf: { name: 'PDF document', extensions: ['pdf'] },
};
ipcMain.handle('save-choose', async (_e, { names, kinds }) => {
  const startDir = lastSaveDir();
  if (names.length === 1 && kinds.length === 1) {
    const kind = kinds[0];
    const r = await dialog.showSaveDialog(win, {
      title: 'Save image',
      defaultPath: path.join(startDir, `${names[0]}.${kind}`),
      filters: [KIND_FILTER[kind]],
    });
    if (r.canceled || !r.filePath) return null;
    let filePath = r.filePath;
    if (path.extname(filePath).toLowerCase() !== '.' + kind) filePath += '.' + kind;
    writeSettings({ lastSaveDir: path.dirname(filePath) });
    return [{ i: 0, kind, filePath }];
  }
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a folder to save in',
    defaultPath: startDir,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const dir = r.filePaths[0];
  writeSettings({ lastSaveDir: dir });
  const out = [];
  names.forEach((n, i) => kinds.forEach((kind) => out.push({ i, kind, filePath: uniquePath(dir, n, '.' + kind) })));
  return out;
});

// Step 2: write the bytes to the chosen paths.
ipcMain.handle('save-write', async (_e, items) => {
  for (const { filePath, bytes } of items) fs.writeFileSync(filePath, Buffer.from(bytes));
  return items.length;
});
