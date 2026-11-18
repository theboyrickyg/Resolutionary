import * as pdfjsLib from './vendor/pdf.min.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;

const DPI = 300;
const $ = (id) => document.getElementById(id);
const drop = $('drop'), hint = $('hint'), area = $('previewArea');
let busy = false, results = [], urls = [];

const notes = {
  a4: 'Scaled as large as fits on A4 at 300 DPI (max 2480 × 3508 px). Same shape as your image, no border.',
  letter: 'Scaled as large as fits on US Letter at 300 DPI (max 2550 × 3300 px). Same shape as your image, no border.',
  original: 'Keeps exactly the same pixels as your image, tagged as 300 DPI.',
};
const updateNote = () => { $('sizeNote').textContent = notes[$('pageMode').value]; };
$('pageMode').addEventListener('change', updateNote);
updateNote();

const setProgress = (fraction) => { $('barFill').style.width = `${Math.round(Math.min(1, fraction) * 100)}%`; };
function showResultsUi(show) {
  ['ready', 'dlPng', 'dlJpg', 'saveBtn', 'tools', 'info'].forEach((id) => $(id).classList.toggle('show', show));
  if (!show) {
    ['sizePanel', 'dimPanel', 'applyRow'].forEach((id) => $(id).classList.remove('show'));
    ['sizeToggle', 'dimToggle'].forEach((id) => $(id).classList.remove('on'));
  }
}

// ---- PNG helpers: add a pHYs chunk so the file is tagged 300 DPI ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function setPngDpi(png, dpi) {
  const ppm = Math.round(dpi / 0.0254); // 300 DPI = 11811 px/metre
  const chunk = new Uint8Array(21);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1;
  dv.setUint32(17, crc32(chunk.subarray(4, 17)));
  // Strip any existing pHYs, then insert after IHDR (8 sig + 25 IHDR = 33).
  const parts = [png.subarray(0, 33)];
  let off = 33;
  while (off < png.length) {
    const len = new DataView(png.buffer, png.byteOffset + off).getUint32(0);
    const type = String.fromCharCode(...png.subarray(off + 4, off + 8));
    const end = off + 12 + len;
    if (type !== 'pHYs') parts.push(png.subarray(off, end));
    off = end;
  }
  parts.splice(1, 0, chunk);
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Set the JFIF header density to 300 DPI (Chromium writes a JFIF APP0 header).
function setJpegDpi(jpg, dpi) {
  const isJfif = jpg[2] === 0xff && jpg[3] === 0xe0 && String.fromCharCode(...jpg.subarray(6, 11)) === 'JFIF\0';
  if (!isJfif) return jpg;
  const out = jpg.slice();
  out[13] = 1; // units: dots per inch
  out[14] = dpi >> 8; out[15] = dpi & 0xff;
  out[16] = dpi >> 8; out[17] = dpi & 0xff;
  return out;
}

const canvasToBytes = (canvas, type, q) =>
  new Promise((res, rej) => canvas.toBlob(async (b) => (b ? res(new Uint8Array(await b.arrayBuffer())) : rej(new Error('Could not encode image'))), type, q));

// ---- Convert one image: image -> PDF -> 300 DPI render -> bin the PDF ----------
async function convertOne(filePath, pageMode, onStep) {
  let pdfPath = null;
  try {
    const { name, bytes } = await window.api.readFile(filePath);
    let bmp;
    try { bmp = await createImageBitmap(new Blob([bytes]), { imageOrientation: 'from-image' }); }
    catch { throw new Error(`"${name}" couldn't be read as an image`); }
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const src = { w: bmp.width, h: bmp.height, size: bytes.length };   // the original upload
    c.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    const mime = /\.jpe?g$/i.test(name) ? 'image/jpeg' : 'image/png';
    const imgBytes = await canvasToBytes(c, mime, 0.95);
    onStep();

    const made = await window.api.makePdf({ srcName: name, imgBytes, mime, widthPx: c.width, heightPx: c.height, pageMode });
    pdfPath = made.pdfPath;
    onStep();

    const pdf = await pdfjsLib.getDocument({ data: made.pdfBytes }).promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: DPI / 72 });
    const out = document.createElement('canvas');
    out.width = Math.round(viewport.width); out.height = Math.round(viewport.height);
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out.width, out.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    await pdf.destroy();
    // Kept in memory only - nothing is written to disk until a download button is clicked.
    const png = setPngDpi(await canvasToBytes(out, 'image/png'), DPI);
    const jpg = setJpegDpi(await canvasToBytes(out, 'image/jpeg', 0.95), DPI);
    onStep();

    await window.api.recycle(pdfPath);
    pdfPath = null;
    onStep();
    const w = out.width, h = out.height;
    out.width = out.height = 0;
    return { base: name.replace(/\.[^.]+$/, '') + '_300dpi', origPng: png, origJpg: jpg, png, jpg, w, h, ow: w, oh: h, src };
  } finally {
    if (pdfPath) { try { await window.api.recycle(pdfPath); } catch {} }
  }
}

async function processFiles(paths) {
  if (busy || !paths || !paths.length) return;
  busy = true;
  $('clearBtn').classList.add('show');
  ['targetMb', 'dimW', 'dimH'].forEach((id) => ($(id).value = ''));
  results = [];
  showResultsUi(false);
  $('err').style.display = 'none'; $('err').textContent = '';
  setProgress(0);

  // Previews
  urls.forEach((u) => URL.revokeObjectURL(u)); urls = [];
  hint.hidden = true;
  area.innerHTML = '';
  const thumbs = [];
  if (paths.length === 1) {
    const img = document.createElement('img');
    img.className = 'single';
    area.appendChild(img);
    thumbs.push({ img, box: null });
  } else {
    const grid = document.createElement('div');
    grid.className = 'grid';
    area.appendChild(grid);
    for (let i = 0; i < paths.length; i++) {
      const box = document.createElement('div'); box.className = 'thumb';
      const img = document.createElement('img'); box.appendChild(img); grid.appendChild(box);
      thumbs.push({ img, box });
    }
  }
  paths.forEach(async (p, i) => {
    try {
      const { bytes } = await window.api.readFile(p);
      const u = URL.createObjectURL(new Blob([bytes])); urls.push(u); thumbs[i].img.src = u;
    } catch {}
  });

  const pageMode = $('pageMode').value;
  const total = paths.length * 4;
  let done = 0;
  const errors = [];
  for (let i = 0; i < paths.length; i++) {
    const startDone = done;
    try {
      results.push(await convertOne(paths[i], pageMode, () => setProgress(++done / total)));
      if (thumbs[i].box) thumbs[i].box.classList.add('done');
    } catch (e) {
      errors.push(e.message || String(e));
      if (thumbs[i].box) thumbs[i].box.classList.add('fail');
      done = startDone + 4; setProgress(done / total);
    }
  }
  setProgress(1);

  if (errors.length) { $('err').textContent = errors.join(' · '); $('err').style.display = 'block'; }
  if (results.length) {
    $('ready').textContent = results.length === 1 ? 'Your 300 DPI file is ready' : `Your ${results.length} 300 DPI files are ready`;
    showResultsUi(true);
    updateInfo();
  }
  busy = false;
}

// ---- UI wiring --------------------------------------------------------------
drop.addEventListener('click', async () => { if (!busy) processFiles(await window.api.pickImages()); });
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => {
  const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean);
  processFiles(paths);
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

async function download(kind) {
  if (!results.length) return;
  await window.api.download(results.map((r) => ({ fileName: `${r.base}.${kind}`, bytes: r[kind] })));
}
$('dlPng').addEventListener('click', () => download('png'));
$('dlJpg').addEventListener('click', () => download('jpg'));

// Save image: you pick the folder (it remembers the last one) and PNG or JPG.
$('saveBtn').addEventListener('click', async () => {
  if (busy || !results.length) return;
  const choice = await window.api.saveChoose(results.map((r) => r.base));
  if (!choice) return;
  await window.api.saveWrite(results.map((r, i) => ({ filePath: choice.files[i], bytes: r[choice.kind] })));
  const btn = $('saveBtn'), label = btn.textContent;
  btn.textContent = results.length === 1 ? '✓ Saved' : `✓ ${results.length} images saved`;
  setTimeout(() => { btn.textContent = label; }, 2000);
});

// ================= REDUCE FILE SIZE / DIMENSIONS =================
const MB = 1024 * 1024;              // matches how Windows shows MB
const MIN_JPG_Q = 0.6;               // lowest JPG quality before we start shrinking pixels instead
const fmtMB = (b) => (b >= MB ? (b / MB).toFixed(2) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

function updateInfo() {
  if (!results.length) { $('info').textContent = ''; return; }
  const sum = (k) => results.reduce((a, r) => a + r[k].length, 0);
  if (results.length === 1) {
    const r = results[0];
    $('info').innerHTML = `<b>Original:</b> ${r.src.w} × ${r.src.h} px · ${fmtMB(r.src.size)}<br>` +
      `<b>300 DPI:</b> ${r.w} × ${r.h} px<br>PNG ${fmtMB(r.png.length)} · JPG ${fmtMB(r.jpg.length)}`;
    $('dimW').placeholder = `Width (${r.w})`; $('dimH').placeholder = `Height (${r.h})`;
  } else {
    const srcTotal = results.reduce((a, r) => a + r.src.size, 0);
    $('info').innerHTML = `<b>Originals:</b> ${results.length} files · ${fmtMB(srcTotal)} in total<br>` +
      `<b>300 DPI:</b> PNG ${fmtMB(sum('png'))} · JPG ${fmtMB(sum('jpg'))} in total`;
    $('dimW').placeholder = 'Width'; $('dimH').placeholder = 'Height';
  }
}

function togglePanel(btn, panel) {
  $(btn).classList.toggle('on');
  $(panel).classList.toggle('show');
  const anyOpen = $('sizePanel').classList.contains('show') || $('dimPanel').classList.contains('show');
  $('applyRow').classList.toggle('show', anyOpen);
}
$('sizeToggle').addEventListener('click', () => togglePanel('sizeToggle', 'sizePanel'));
$('dimToggle').addEventListener('click', () => togglePanel('dimToggle', 'dimPanel'));

// With one image and "Keep proportions" on, typing one side fills in the other.
function autoFill(from) {
  if (!$('lockAspect').checked || results.length !== 1) return;
  const r = results[0], v = parseInt($(from).value, 10);
  if (!v) return;
  if (from === 'dimW') $('dimH').value = Math.max(1, Math.round((v * r.oh) / r.ow));
  else $('dimW').value = Math.max(1, Math.round((v * r.ow) / r.oh));
}
$('dimW').addEventListener('input', () => autoFill('dimW'));
$('dimH').addEventListener('input', () => autoFill('dimH'));

// Work out the target pixel size for one image (never enlarges).
function targetDims(r) {
  const dimOn = $('dimPanel').classList.contains('show');
  const W = dimOn ? parseInt($('dimW').value, 10) || 0 : 0;
  const H = dimOn ? parseInt($('dimH').value, 10) || 0 : 0;
  let w = r.ow, h = r.oh;
  if (W || H) {
    if ($('lockAspect').checked) {
      const s = Math.min(W ? W / r.ow : Infinity, H ? H / r.oh : Infinity, 1);
      w = r.ow * s; h = r.oh * s;
    } else {
      w = W ? Math.min(W, r.ow) : r.ow;
      h = H ? Math.min(H, r.oh) : r.oh;
    }
  }
  return [Math.max(1, Math.round(w)), Math.max(1, Math.round(h))];
}

function drawScaled(bmp, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  return c;
}

// PNG is lossless, so the only way to make it smaller is fewer pixels.
async function fitPng(bmp, w, h, target) {
  let s = 1, best = null;
  for (let i = 0; i < 10; i++) {
    const cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
    const bytes = await canvasToBytes(drawScaled(bmp, cw, ch), 'image/png');
    if (!target || bytes.length <= target) { best = { bytes, w: cw, h: ch }; break; }
    best = { bytes, w: cw, h: ch, over: true };
    if (cw <= 16 || ch <= 16) break;
    s *= Math.sqrt(target / bytes.length) * 0.97;
  }
  return best;
}

// JPG: find the highest quality that fits; only shrink the pixels if even MIN_JPG_Q is too big.
async function fitJpg(bmp, w, h, target) {
  let c = drawScaled(bmp, w, h);
  let bytes = await canvasToBytes(c, 'image/jpeg', 0.95);
  if (!target || bytes.length <= target) return { bytes, w, h };
  let lo = MIN_JPG_Q, hi = 0.95, best = null;
  const atLo = await canvasToBytes(c, 'image/jpeg', lo);
  if (atLo.length <= target) {
    best = atLo;
    for (let i = 0; i < 7; i++) {
      const q = (lo + hi) / 2;
      const b = await canvasToBytes(c, 'image/jpeg', q);
      if (b.length <= target) { best = b; lo = q; } else hi = q;
    }
    return { bytes: best, w, h };
  }
  // Still too big at the lowest quality we allow: reduce pixels at good quality instead.
  let s = 1, size = atLo.length, out = { bytes: atLo, w, h, over: true };
  for (let i = 0; i < 10; i++) {
    s *= Math.sqrt(target / size) * 0.97;
    const cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
    c = drawScaled(bmp, cw, ch);
    const b = await canvasToBytes(c, 'image/jpeg', 0.85);
    size = b.length;
    out = { bytes: b, w: cw, h: ch, over: b.length > target };
    if (b.length <= target || cw <= 16 || ch <= 16) break;
  }
  return out;
}

async function applyAdjust() {
  if (busy || !results.length) return;
  busy = true;
  const sizeOn = $('sizePanel').classList.contains('show');
  const mb = parseFloat($('targetMb').value);
  const target = sizeOn && mb > 0 ? Math.floor(mb * MB) : 0;
  $('err').style.display = 'none';
  setProgress(0);
  let missed = 0;
  try {
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const [w, h] = targetDims(r);
      if (!target && w === r.ow && h === r.oh) {
        r.png = r.origPng; r.jpg = r.origJpg; r.w = r.ow; r.h = r.oh;
      } else {
        const bmp = await createImageBitmap(new Blob([r.origPng]));
        const p = await fitPng(bmp, w, h, target);
        const j = await fitJpg(bmp, w, h, target);
        bmp.close();
        if (p.over || j.over) missed++;
        r.png = setPngDpi(p.bytes, DPI);
        r.jpg = setJpegDpi(j.bytes, DPI);
        r.w = j.w; r.h = j.h;
        if (p.w !== j.w) r.pngDims = [p.w, p.h]; else delete r.pngDims;
      }
      setProgress((i + 1) / results.length);
    }
  } catch (e) {
    $('err').textContent = e.message || String(e); $('err').style.display = 'block';
  }
  updateInfo();
  const r0 = results[0];
  if (results.length === 1 && r0.pngDims) {
    $('info').innerHTML = `<b>Original:</b> ${r0.src.w} × ${r0.src.h} px · ${fmtMB(r0.src.size)}<br>` +
      `<b>PNG:</b> ${r0.pngDims[0]} × ${r0.pngDims[1]} px · ${fmtMB(r0.png.length)}<br><b>JPG:</b> ${r0.w} × ${r0.h} px · ${fmtMB(r0.jpg.length)}`;
  }
  if (missed) {
    $('err').textContent = 'That size is too small to reach — this is the smallest it can go.';
    $('err').style.display = 'block';
  }
  busy = false;
}

$('applyBtn').addEventListener('click', applyAdjust);
$('resetBtn').addEventListener('click', () => {
  if (busy) return;
  ['targetMb', 'dimW', 'dimH'].forEach((id) => ($(id).value = ''));
  for (const r of results) { r.png = r.origPng; r.jpg = r.origJpg; r.w = r.ow; r.h = r.oh; delete r.pngDims; }
  $('err').style.display = 'none';
  updateInfo();
});

// ================= CLEAR UPLOADS =================
$('clearBtn').addEventListener('click', () => {
  if (busy) return;
  results = [];
  urls.forEach((u) => URL.revokeObjectURL(u)); urls = [];
  area.innerHTML = '';
  hint.hidden = false;
  setProgress(0);
  $('err').style.display = 'none'; $('err').textContent = '';
  ['targetMb', 'dimW', 'dimH'].forEach((id) => ($(id).value = ''));
  showResultsUi(false);
  $('clearBtn').classList.remove('show');
});
