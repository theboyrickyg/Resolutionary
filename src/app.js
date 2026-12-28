const DPI = 300;
const $ = (id) => document.getElementById(id);
const drop = $('drop'), hint = $('hint'), area = $('previewArea');
let busy = false;
let loading = 0;         // uploads still being opened
// Every upload on the board. result is its working copy: made from the original as soon as it's
// uploaded (so the tools work straight away), and replaced by the 300 DPI version if converted.
let items = [];          // { path, name, url, src:{w,h,size}, result, failed, el }
const results = () => items.filter((it) => it.result).map((it) => it.result);

// Every image is enlarged (or reduced) to the biggest size that fits inside this box at 300 DPI.
// 2588 x 3508 px = 8.625 x 11.69 in, which is big enough for A4 (2480 x 3508),
// US Letter (2550 x 3300) and KDP 8.5 x 11 with bleed (2588 x 3375). Wide images use it turned sideways.
const BOX_SHORT = 2588, BOX_LONG = 3508;

const setProgress = (fraction, label = 'Converting') => {
  const pct = Math.round(Math.min(1, fraction) * 100);
  $('barWrap').classList.remove('hide');
  $('barFill').style.width = `${pct}%`;
  $('pct').hidden = false;
  $('pct').textContent = `${label.toUpperCase()}… ${pct}%`;
};
const hideProgress = () => { $('barWrap').classList.add('hide'); $('pct').hidden = true; $('barFill').style.width = '0%'; };
const showErr = (id, msg) => { $(id).textContent = msg; $(id).style.display = msg ? 'block' : 'none'; };

// ================= HUD FRAME (drawn to fit the board) =================
function drawFrame() {
  const svg = $('frame'), w = drop.clientWidth, h = drop.clientHeight;
  if (!w || !h) return;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  const c = 26, nW = Math.min(300, w * 0.42), nD = 14, cx = w / 2;
  const outer = [
    [c, 0], [cx - nW / 2, 0], [cx - nW / 2 + nD, nD], [cx + nW / 2 - nD, nD], [cx + nW / 2, 0], [w - c, 0], [w, c],
    [w, h * 0.3], [w - 10, h * 0.3 + 10], [w - 10, h * 0.7 - 10], [w, h * 0.7],
    [w, h - c], [w - c, h], [cx + nW / 2, h], [cx + nW / 2 - nD, h - nD], [cx - nW / 2 + nD, h - nD], [cx - nW / 2, h], [c, h], [0, h - c],
    [0, h * 0.7], [10, h * 0.7 - 10], [10, h * 0.3 + 10], [0, h * 0.3], [0, c],
  ].map((p) => p.join(',')).join(' ');
  const plus = (x, y) => `<path d="M${x - 8} ${y}h16M${x} ${y - 8}v16" stroke="#ff3d9a" stroke-width="2" filter="url(#gp)"/>`;
  const seg = (x1, y1, x2, y2, col) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="4" stroke-linecap="round" filter="url(#gg)"/>`;
  const hatch = (x, y) => Array.from({ length: 5 }, (_, i) => `<line x1="${x + i * 9}" y1="${y + 7}" x2="${x + i * 9 + 6}" y2="${y}" stroke="#6f8bb0" stroke-width="2"/>`).join('');
  svg.innerHTML = `
    <defs>
      <filter id="gc" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
      <filter id="gg" x="-50%" y="-200%" width="200%" height="500%"><feGaussianBlur stdDeviation="3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
      <filter id="gp" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    </defs>
    <polygon points="${outer}" fill="none" stroke="#3ee6ff" stroke-width="2.2" filter="url(#gc)"/>
    <polygon points="${outer}" fill="none" stroke="rgba(62,230,255,.25)" stroke-width="1" transform="translate(${w * 0.006},${h * 0.006}) scale(${1 - 0.012})"/>
    ${seg(cx - nW * 0.22, nD - 1, cx + nW * 0.22, nD - 1, '#3dffa8')}
    ${seg(cx - nW * 0.22, h - nD + 1, cx + nW * 0.22, h - nD + 1, '#3dffa8')}
    ${seg(4, h * 0.42, 4, h * 0.58, '#3dffa8')} ${seg(w - 4, h * 0.42, w - 4, h * 0.58, '#3dffa8')}
    ${hatch(cx - nW / 2 + 22, 3)} ${hatch(cx + nW / 2 - 66, 3)}
    ${hatch(cx - nW / 2 + 22, h - 10)} ${hatch(cx + nW / 2 - 66, h - 10)}
    ${plus(58, 56)} ${plus(w - 58, 56)} ${plus(58, h - 56)} ${plus(w - 58, h - 56)}`;
}
new ResizeObserver(drawFrame).observe(drop);
drawFrame();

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

// ================= OPENING ANY IMAGE TYPE =================
// Returns a canvas holding the image (phone-photo rotation applied) plus the original file size.
async function loadImage(filePath) {
  const { name, bytes } = await window.api.readFile(filePath);
  const special = await window.api.specialKind(filePath);
  const c = document.createElement('canvas');
  if (special) {
    let px;
    try { px = await window.api.decodeSpecial(filePath); }
    catch (e) { throw new Error(`"${name}" couldn't be opened`); }
    c.width = px.width; c.height = px.height;
    const data = new Uint8ClampedArray(px.data.buffer, px.data.byteOffset, px.width * px.height * 4);
    c.getContext('2d').putImageData(new ImageData(data, px.width, px.height), 0, 0);
  } else if (/\.svgz?$/i.test(name)) {
    // Vector image: draw it big so the 300 DPI version is sharp.
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      const w0 = img.naturalWidth || 1000, h0 = img.naturalHeight || 1000;
      const s = 3000 / Math.max(w0, h0);
      c.width = Math.round(w0 * s); c.height = Math.round(h0 * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    } catch { throw new Error(`"${name}" couldn't be opened`); }
    finally { URL.revokeObjectURL(url); }
  } else {
    let bmp;
    try { bmp = await createImageBitmap(new Blob([bytes]), { imageOrientation: 'from-image' }); }
    catch { throw new Error(`"${name}" couldn't be opened as an image`); }
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
  }
  return { name, canvas: c, size: bytes.length };
}

// A working copy of one image. converted = it has been through Convert to 300 DPI.
function makeWork(name, png, jpg, w, h, src, converted) {
  const stem = name.replace(/\.[^.]+$/, '');
  return { name, base: stem + (converted ? '_300dpi' : '_edited'), origPng: png, origJpg: jpg, png, jpg, w, h, ow: w, oh: h, src, converted };
}
// Put the image on white, like paper (see-through parts would otherwise turn black in a JPG).
function onWhite(c) {
  const out = document.createElement('canvas');
  out.width = c.width; out.height = c.height;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(c, 0, 0);
  return out;
}

// ================= CONVERT ONE: resize straight to 300 DPI (no PDF step) =================
// Draw at the new size in halving steps when shrinking a lot, so the result stays sharp.
function resizeCanvas(src, w, h) {
  let cur = src;
  while (cur.width / 2 >= w && cur.height / 2 >= h) {
    const half = document.createElement('canvas');
    half.width = Math.round(cur.width / 2); half.height = Math.round(cur.height / 2);
    const hc = half.getContext('2d');
    hc.imageSmoothingEnabled = true; hc.imageSmoothingQuality = 'high';
    hc.drawImage(cur, 0, 0, half.width, half.height);
    if (cur !== src) cur.width = cur.height = 0;
    cur = half;
  }
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); // see-through areas become white, as on paper
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, w, h);
  if (cur !== src) cur.width = cur.height = 0;
  return out;
}

async function convertOne(it, onStep) {
  const { name, canvas: c, size } = await loadImage(it.path);
  const src = { w: c.width, h: c.height, size };
  onStep();
  const [bw, bh] = c.width > c.height ? [BOX_LONG, BOX_SHORT] : [BOX_SHORT, BOX_LONG];
  const s = Math.min(bw / c.width, bh / c.height);
  const w = Math.max(1, Math.floor(c.width * s)), h = Math.max(1, Math.floor(c.height * s));
  const out = resizeCanvas(c, w, h);
  c.width = c.height = 0;
  onStep();
  // Kept in memory only - nothing is written to disk until Download image is clicked.
  const png = setPngDpi(await canvasToBytes(out, 'image/png'), DPI);
  onStep();
  const jpg = setJpegDpi(await canvasToBytes(out, 'image/jpeg', 0.95), DPI);
  onStep();
  out.width = out.height = 0;
  return makeWork(name, png, jpg, w, h, src, true);
}

// ================= BOARD (uploads) =================
async function addFiles(paths) {
  if (busy || !paths || !paths.length) return;
  const known = new Set(items.map((it) => it.path));
  const fresh = paths.filter((p) => p && !known.has(p));
  if (!fresh.length) return;
  for (const p of fresh) items.push({ path: p, name: p.split(/[\\/]/).pop(), url: null, src: null, result: null, failed: null });
  hideProgress();
  showErr('err', '');
  renderBoard();
  refreshUi();
  // Open each one and make its working copy, without converting anything.
  const todo = items.filter((x) => fresh.includes(x.path));
  loading += todo.length;
  refreshUi();
  for (const it of todo) {
    try {
      const { name, canvas, size } = await loadImage(it.path);
      it.src = { w: canvas.width, h: canvas.height, size };
      const flat = onWhite(canvas);
      canvas.width = canvas.height = 0;
      const png = setPngDpi(await canvasToBytes(flat, 'image/png'), DPI);
      const jpg = setJpegDpi(await canvasToBytes(flat, 'image/jpeg', 0.95), DPI);
      it.result = makeWork(name, png, jpg, flat.width, flat.height, it.src, false);
      flat.width = flat.height = 0;
      setPreview(it);
    } catch (e) {
      it.failed = e.message || String(e);
    }
    loading--;
    updateItemView(it);
    refreshUi();
  }
}

function renderBoard() {
  area.innerHTML = '';
  hint.hidden = items.length > 0;
  $('clearBtn').classList.toggle('show', items.length > 0);
  if (!items.length) return;
  if (items.length === 1) {
    const it = items[0];
    const stage = document.createElement('div');
    stage.className = 'stage';
    stage.innerHTML = `<div class="edge"></div><div class="ruler t"></div><div class="ruler b"></div><div class="ruler l"></div><div class="ruler r"></div>
      <div class="tframe"><i class="a"></i><i class="b"></i><i class="c"></i><i class="d"></i></div>
      <img alt=""><div class="cross"></div><div class="tag tr"></div><div class="tag br">Preview active<span class="bars"></span></div>`;
    area.appendChild(stage);
    it.el = stage;
  } else {
    const grid = document.createElement('div');
    grid.className = 'grid';
    for (const it of items) {
      const box = document.createElement('div');
      box.className = 'thumb';
      box.innerHTML = '<img alt=""><div class="st"></div><div class="dims"></div>';
      grid.appendChild(box);
      it.el = box;
    }
    area.appendChild(grid);
  }
  items.forEach(updateItemView);
}

// Show the current version of the image on the board (so you can see what was trimmed).
function setPreview(it) {
  if (!it.result) return;
  if (it.url) URL.revokeObjectURL(it.url);
  it.url = URL.createObjectURL(new Blob([it.result.png], { type: 'image/png' }));
  updateItemView(it);
}
const isEdited = (r) => r.png !== r.origPng;

function updateItemView(it) {
  if (!it.el) return;
  const img = it.el.querySelector('img');
  if (it.url && img.src !== it.url) img.src = it.url;
  if (it.el.classList.contains('stage')) {
    const tag = it.el.querySelector('.tag.tr');
    if (it.failed) { tag.className = 'tag tr'; tag.textContent = 'Could not open'; }
    else if (it.result) {
      const r = it.result, label = r.converted ? '300 DPI ready' : isEdited(r) ? 'Edited' : 'Uploaded';
      tag.className = 'tag tr' + (r.converted || isEdited(r) ? ' ok' : '');
      tag.innerHTML = `${label}<br>${r.w} × ${r.h} px`;
    }
  } else {
    it.el.classList.toggle('done', !!(it.result && it.result.converted));
    it.el.classList.toggle('fail', !!it.failed);
    it.el.querySelector('.st').textContent = it.failed ? '✕' : it.result && it.result.converted ? '✓' : '';
    const d = it.failed ? 'Could not open' : it.result ? `${it.result.w} × ${it.result.h}` : it.src ? `${it.src.w} × ${it.src.h}` : '';
    it.el.querySelector('.dims').textContent = d;
  }
}

// What still needs converting.
const pending = () => items.filter((it) => !it.failed && it.result && !it.result.converted);

function refreshUi() {
  const res = results();
  const bad = items.filter((it) => it.failed);
  if (bad.length && !busy) showErr('err', bad.map((it) => it.failed).join(' · '));
  const needs = pending().length > 0;
  const ready = res.length > 0 && !loading;                 // something to work on
  const allConverted = ready && !needs;
  // Convert is greyed out until an image is uploaded. The tools work straight away,
  // on the original or (once converted) on the 300 DPI version.
  const convLocked = !items.length || !ready;
  $('convCard').classList.toggle('locked', convLocked);
  $('convLock').hidden = !convLocked;
  $('toolsCard').classList.toggle('locked', !ready);
  $('toolsLock').hidden = ready;
  $('convertBtn').disabled = busy || !needs || !!loading;
  $('convertBtn').textContent = needs
    ? (res.length > 1 ? `Convert ${pending().length} to 300 DPI` : 'Convert to 300 DPI')
    : allConverted ? '✓ Converted' : 'Convert to 300 DPI';
  $('ready').classList.toggle('show', allConverted && !busy);
  $('info').classList.toggle('show', ready);
  if (!ready) {
    ['sizePanel', 'dimPanel', 'applyRow'].forEach((id) => $(id).classList.remove('show'));
    ['sizeToggle', 'dimToggle'].forEach((id) => $(id).classList.remove('on'));
    showErr('err2', '');
    $('askBox').classList.remove('show');
  } else {
    $('readyText').textContent = res.length === 1 ? '300 DPI IMAGE READY' : `${res.length} 300 DPI IMAGES READY`;
    updateInfo();
  }
}
refreshUi();

async function convertAll() {
  if (busy) return;
  const todo = pending();
  if (!todo.length) return;
  busy = true;
  $('convertBtn').disabled = true;
  $('convertBtn').textContent = 'Converting…';
  $('ready').classList.remove('show');
  showErr('err', '');
  ['targetMb', 'dimW', 'dimH'].forEach((id) => ($(id).value = ''));
  hideAsk();
  const total = todo.length * 4;
  let done = 0;
  const errors = [];
  setProgress(0);
  for (const it of todo) {
    const start = done;
    try {
      it.result = await convertOne(it, () => setProgress(++done / total));
      setPreview(it);
    } catch (e) {
      it.failed = e.message || String(e);
      errors.push(it.failed);
      done = start + 4; setProgress(done / total);
    }
    updateItemView(it);
  }
  setProgress(1);
  await new Promise((r) => setTimeout(r, 450)); // let the bar visibly finish, then it disappears
  hideProgress();
  if (errors.length) showErr('err', errors.join(' · '));
  busy = false;
  refreshUi();
}
$('convertBtn').addEventListener('click', convertAll);

// ---- upload wiring ----
drop.addEventListener('click', async (e) => {
  if (e.target.closest('#clearBtn') || busy) return;
  addFiles(await window.api.pickImages());
});
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => {
  addFiles([...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean));
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

// ================= CLEAR UPLOADS =================
$('clearBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  if (busy || loading) return;
  items.forEach((it) => it.url && URL.revokeObjectURL(it.url));
  items = [];
  hideProgress();
  showErr('err', ''); showErr('err2', '');
  ['targetMb', 'dimW', 'dimH'].forEach((id) => ($(id).value = ''));
  renderBoard();
  refreshUi();
});

// ================= DOWNLOAD IMAGE in the ticked formats =================
// Opens a Save box in the last folder used (Downloads the first time), then shows the file.
const chosenKinds = () => ['jpg', 'png', 'pdf'].filter((k) => $('fmt' + k[0].toUpperCase() + k.slice(1)).checked);
async function bytesFor(r, kind) {
  if (kind === 'pdf') return await window.api.makeOutPdf({ jpg: r.jpg, w: r.w, h: r.h, title: r.base });
  return r[kind];
}
function flash(btn, text) {
  const span = btn.querySelector('span'), label = span.textContent;
  span.textContent = text;
  setTimeout(() => { span.textContent = label; }, 2000);
}

$('dlBtn').addEventListener('click', async () => {
  const res = results(), kinds = chosenKinds();
  if (!kinds.length) { showErr('err2', 'Tick at least one format: .JPG, .PNG or .PDF'); return; }
  showErr('err2', '');
  if (busy || !res.length) return;
  busy = true;
  try {
    const plan = await window.api.saveChoose({ names: res.map((r) => r.base), kinds });
    if (!plan) return;
    const files = [];
    for (const p of plan) files.push({ filePath: p.filePath, bytes: await bytesFor(res[p.i], p.kind) });
    await window.api.saveWrite(files);
    flash($('dlBtn'), files.length === 1 ? '✓ Downloaded' : `✓ ${files.length} files downloaded`);
  } catch (e) {
    showErr('err2', e.message || String(e));
  } finally { busy = false; }
});

// ================= "IS THIS FILE SIZE OK?" after reducing dimensions =================
function askAboutSize() {
  const res = results();
  const kinds = chosenKinds().length ? chosenKinds() : ['png', 'jpg'];
  const total = (k) => res.reduce((a, r) => a + r[k === 'pdf' ? 'jpg' : k].length, 0);
  $('askSize').textContent = kinds.map((k) => `${k.toUpperCase()} ${k === 'pdf' ? '≈ ' : ''}${fmtMB(total(k))}`).join(' · ');
  $('askBox').classList.add('show');
}
const hideAsk = () => $('askBox').classList.remove('show');
$('askYes').addEventListener('click', hideAsk);
$('askNo').addEventListener('click', () => {
  hideAsk();
  if (!$('sizePanel').classList.contains('show')) togglePanel('sizeToggle', 'sizePanel');
  $('targetMb').focus();
});
['fmtJpg', 'fmtPng', 'fmtPdf'].forEach((id) => $(id).addEventListener('change', () => {
  if ($('askBox').classList.contains('show')) askAboutSize();
}));

// ================= REDUCE FILE SIZE / DIMENSIONS =================
const MB = 1024 * 1024;              // matches how Windows shows MB
const MIN_JPG_Q = 0.6;               // lowest JPG quality before we start shrinking pixels instead
const fmtMB = (b) => (b >= MB ? (b / MB).toFixed(2) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

function updateInfo() {
  const res = results();
  if (!res.length) { $('info').textContent = ''; return; }
  const sum = (k) => res.reduce((a, r) => a + r[k].length, 0);
  const nowLabel = (r) => (r.converted ? '300 DPI:' : 'Now:');
  if (res.length === 1) {
    const r = res[0];
    const pngLine = r.pngDims ? `<br><span class="s">PNG ${r.pngDims[0]} × ${r.pngDims[1]} px</span>` : '';
    const trimLine = r.trim ? `<br><span class="o">Trimmed:</span> ${r.trim}` : '';
    $('info').innerHTML = `<span class="o">Original:</span> ${r.src.w} × ${r.src.h} px · ${fmtMB(r.src.size)}<br>` +
      `<span class="n">${nowLabel(r)}</span> ${r.w} × ${r.h} px${pngLine}${trimLine}<br><span class="s">PNG ${fmtMB(r.png.length)} · JPG ${fmtMB(r.jpg.length)}</span>`;
    $('dimW').placeholder = `Width (${r.ow})`; $('dimH').placeholder = `Height (${r.oh})`;
  } else {
    const srcTotal = res.reduce((a, r) => a + r.src.size, 0);
    const label = res.every((r) => r.converted) ? '300 DPI:' : 'Now:';
    $('info').innerHTML = `<span class="o">Originals:</span> ${res.length} files · ${fmtMB(srcTotal)} in total<br>` +
      `<span class="n">${label}</span> <span class="s">PNG ${fmtMB(sum('png'))} · JPG ${fmtMB(sum('jpg'))}</span> in total`;
    $('dimW').placeholder = 'Width'; $('dimH').placeholder = 'Height';
  }
}

function togglePanel(btn, panel) {
  if (busy) return;
  $(btn).classList.toggle('on');
  $(panel).classList.toggle('show');
  const anyOpen = $('sizePanel').classList.contains('show') || $('dimPanel').classList.contains('show');
  $('applyRow').classList.toggle('show', anyOpen);
}
$('sizeToggle').addEventListener('click', () => togglePanel('sizeToggle', 'sizePanel'));
$('dimToggle').addEventListener('click', () => togglePanel('dimToggle', 'dimPanel'));

const exactMode = () => $('modeExact').checked;
function onModeChange() {
  $('exactNote').hidden = !exactMode();
  if (!exactMode()) autoFill('dimW');
}
['modeFit', 'modeExact'].forEach((id) => $(id).addEventListener('change', onModeChange));

// Keep shape, one image: typing one side fills in the other.
function autoFill(from) {
  if (exactMode() || results().length !== 1) return;
  const r = results()[0], v = parseInt($(from).value, 10);
  if (!v) return;
  if (from === 'dimW') $('dimH').value = Math.max(1, Math.round((v * r.oh) / r.ow));
  else $('dimW').value = Math.max(1, Math.round((v * r.ow) / r.oh));
}
$('dimW').addEventListener('input', () => autoFill('dimW'));
$('dimH').addEventListener('input', () => autoFill('dimH'));

// Work out the new pixel size for one image. Never enlarges.
// Keep shape: shrink to fit inside W x H. Exact size: exactly W x H, trimming edges (needs a big enough image).
function planDims(r) {
  const dimOn = $('dimPanel').classList.contains('show');
  const W = dimOn ? parseInt($('dimW').value, 10) || 0 : 0;
  const H = dimOn ? parseInt($('dimH').value, 10) || 0 : 0;
  if (dimOn && exactMode() && (W || H)) {
    if (!W || !H) return { error: 'For an exact size, enter both the width and the height.' };
    if (W > r.ow || H > r.oh) {
      return { error: `"${r.name}" is only ${r.ow} × ${r.oh} px, so it can't be made ${W} × ${H} px without enlarging it.` };
    }
    return { mode: 'exact', w: W, h: H };
  }
  let w = r.ow, h = r.oh;
  if (W || H) {
    const sc = Math.min(W ? W / r.ow : Infinity, H ? H / r.oh : Infinity, 1);
    w = r.ow * sc; h = r.oh * sc;
  }
  return { mode: 'fit', w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
}

// ---- Exact size: shrink as little as possible, then trim the least important edges ----
// "Importance" is how much detail there is (edges, texture). Plain background scores low, so it's
// what gets trimmed. A slight pull towards the centre stops it chasing tiny details at the very edge.
function bestOffset(profile, win) {
  const n = profile.length, maxPos = n - win;
  if (maxPos <= 0) return 0;
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + profile[i];
  const total = pre[n] || 1, mid = maxPos / 2;
  let best = mid, bestScore = -Infinity;
  for (let pos = 0; pos <= maxPos; pos++) {
    const kept = (pre[pos + win] - pre[pos]) / total;          // share of the detail we keep
    const score = kept - 0.08 * (Math.abs(pos - mid) / (mid || 1));
    if (score > bestScore) { bestScore = score; best = pos; }
  }
  return best;
}
function detailProfiles(canvas) {
  const k = Math.min(1, 360 / Math.max(canvas.width, canvas.height));
  const sw = Math.max(1, Math.round(canvas.width * k)), sh = Math.max(1, Math.round(canvas.height * k));
  const small = document.createElement('canvas');
  small.width = sw; small.height = sh;
  const sx = small.getContext('2d', { willReadFrequently: true });
  sx.imageSmoothingEnabled = true; sx.imageSmoothingQuality = 'high';
  sx.drawImage(canvas, 0, 0, sw, sh);
  const d = sx.getImageData(0, 0, sw, sh).data;
  const lum = new Float32Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  const cols = new Float64Array(sw), rows = new Float64Array(sh);
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const i = y * sw + x;
      const e = Math.abs(lum[i + 1] - lum[i - 1]) + Math.abs(lum[i + sw] - lum[i - sw]);
      cols[x] += e; rows[y] += e;
    }
  }
  return { cols, rows, k: sw / canvas.width };
}
function smartCrop(srcBmp, W, H) {
  const s = Math.max(W / srcBmp.width, H / srcBmp.height);
  const sw = Math.max(W, Math.round(srcBmp.width * s)), sh = Math.max(H, Math.round(srcBmp.height * s));
  const scaled = (sw === srcBmp.width && sh === srcBmp.height) ? srcBmp : resizeCanvas(srcBmp, sw, sh);
  const exX = sw - W, exY = sh - H;
  let ox = 0, oy = 0;
  if (exX > 0 || exY > 0) {
    const { cols, rows, k } = detailProfiles(scaled);
    if (exX > 0) ox = Math.min(exX, Math.max(0, Math.round(bestOffset(cols, Math.max(1, Math.round(W * k))) / k)));
    if (exY > 0) oy = Math.min(exY, Math.max(0, Math.round(bestOffset(rows, Math.max(1, Math.round(H * k))) / k)));
  }
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.drawImage(scaled, ox, oy, W, H, 0, 0, W, H);
  if (scaled !== srcBmp) scaled.width = scaled.height = 0;
  const parts = [];
  if (oy) parts.push(`${oy} px top`);
  if (exY - oy) parts.push(`${exY - oy} px bottom`);
  if (ox) parts.push(`${ox} px left`);
  if (exX - ox) parts.push(`${exX - ox} px right`);
  return { canvas: out, trim: parts.join(' · ') };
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
async function fitPng(bmp, w, h, target, lockSize) {
  if (lockSize) {
    const bytes = await canvasToBytes(drawScaled(bmp, w, h), 'image/png');
    return { bytes, w, h, over: !!target && bytes.length > target };
  }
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
async function fitJpg(bmp, w, h, target, lockSize) {
  let c = drawScaled(bmp, w, h);
  let bytes = await canvasToBytes(c, 'image/jpeg', 0.95);
  if (!target || bytes.length <= target) return { bytes, w, h };
  // At an exact size the pixels can't change, so allow more compression instead.
  let lo = lockSize ? 0.3 : MIN_JPG_Q, hi = 0.95, best = null;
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
  if (lockSize) return { bytes: atLo, w, h, over: true };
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
  const res = results();
  if (busy || loading || !res.length) return;
  busy = true;
  const sizeOn = $('sizePanel').classList.contains('show');
  const mb = parseFloat($('targetMb').value);
  const target = sizeOn && mb > 0 ? Math.floor(mb * MB) : 0;
  showErr('err2', '');
  $('ready').classList.remove('show');
  setProgress(0, 'Applying');
  let missed = 0, missedExact = 0;
  const problems = [];
  try {
    for (let i = 0; i < res.length; i++) {
      const r = res[i];
      const plan = planDims(r);
      if (plan.error) { problems.push(plan.error); setProgress((i + 1) / res.length, 'Applying'); continue; }
      const { w, h } = plan;
      if (!target && plan.mode === 'fit' && w === r.ow && h === r.oh) {
        r.png = r.origPng; r.jpg = r.origJpg; r.w = r.ow; r.h = r.oh; delete r.pngDims; delete r.trim;
      } else {
        const bmp = await createImageBitmap(new Blob([r.origPng]));
        let src = bmp;
        delete r.trim;
        if (plan.mode === 'exact') {
          const cropped = smartCrop(bmp, w, h);
          src = cropped.canvas;
          if (cropped.trim) r.trim = cropped.trim;
        }
        const lock = plan.mode === 'exact';
        const p = await fitPng(src, w, h, target, lock);
        const j = await fitJpg(src, w, h, target, lock);
        bmp.close();
        if (src !== bmp) src.width = src.height = 0;
        if (p.over || j.over) { missed++; if (lock) missedExact++; }
        r.png = setPngDpi(p.bytes, DPI);
        r.jpg = setJpegDpi(j.bytes, DPI);
        r.w = j.w; r.h = j.h;
        if (p.w !== j.w) r.pngDims = [p.w, p.h]; else delete r.pngDims;
      }
      setPreview(items.find((it) => it.result === r));
      setProgress((i + 1) / res.length, 'Applying');
    }
  } catch (e) {
    showErr('err2', e.message || String(e));
  }
  await new Promise((r) => setTimeout(r, 350));
  hideProgress();
  $('ready').classList.toggle('show', results().every((r) => r.converted));
  items.forEach(updateItemView);
  updateInfo();
  if (problems.length) showErr('err2', problems.join(' · '));
  else if (missedExact) showErr('err2', "At this exact size it can't get that small. The JPG is compressed as far as it can go; a PNG can only get smaller by losing pixels.");
  else if (missed) showErr('err2', 'That size is too small to reach — this is the smallest it can go.');
  // Reduced the dimensions only? Tell them the new file size and ask if it's OK.
  const dimsUsed = $('dimPanel').classList.contains('show') && (parseInt($('dimW').value, 10) || parseInt($('dimH').value, 10));
  if (dimsUsed && !target) askAboutSize(); else hideAsk();
  busy = false;
}

$('applyBtn').addEventListener('click', applyAdjust);
$('resetBtn').addEventListener('click', () => {
  if (busy) return;
  ['targetMb', 'dimW', 'dimH'].forEach((id) => ($(id).value = ''));
  for (const r of results()) { r.png = r.origPng; r.jpg = r.origJpg; r.w = r.ow; r.h = r.oh; delete r.pngDims; delete r.trim; }
  items.forEach(setPreview);
  showErr('err2', '');
  hideAsk();
  items.forEach(updateItemView);
  updateInfo();
});
