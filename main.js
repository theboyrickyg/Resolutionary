const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { PDFDocument } = require('pdf-lib');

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

// --- Download image: you choose where (starts in Downloads); the last folder used is remembered
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function writeSettings(patch) {
  try { fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), ...patch }, null, 2)); } catch {}
}
function lastSaveDir() {
  const d = readSettings().lastSaveDir;
  return d && fs.existsSync(d) ? d : app.getPath('downloads');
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
      title: 'Download image',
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
    title: 'Choose a folder to download to',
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

// Step 2: write the bytes to the chosen paths, then show them in their folder.
ipcMain.handle('save-write', async (_e, items) => {
  for (const { filePath, bytes } of items) fs.writeFileSync(filePath, Buffer.from(bytes));
  if (items.length === 1) shell.showItemInFolder(items[0].filePath); // highlight the file
  else if (items.length > 1) shell.openPath(path.dirname(items[0].filePath));
  return items.length;
});
