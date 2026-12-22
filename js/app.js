'use strict';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const EMPTY = 255;       // transparent pixel index
const MAX_COLORS = 128;

/* ---------- Settings ---------- */

const DEFAULTS = {
  size: 160, colors: 32, palette: 'auto', face: 70, detail: 50, smooth: 35, sharpen: 30, outline: 0,
  cleanup: 1, dither: 'none', ditherAmt: 60,
  cutout: false, autotone: true, bright: 0, contrast: 0, sat: 10, warm: 0,
};
const PHOTO_KEYS = ['autotone', 'bright', 'contrast', 'sat', 'warm'];

const SLIDERS = {
  convert: [
    ['size', 'Çözünürlük', 32, 256, 8],
    ['face', 'Yüz ayrıntısı', 0, 100, 5],
    ['detail', 'Ayrıntı koruma', 0, 100, 5],
    ['smooth', 'Yüzey sadeleştirme', 0, 100, 5],
    ['sharpen', 'Keskinlik', 0, 100, 5],
    ['outline', 'Kenar çizgisi', 0, 100, 5],
    ['cleanup', 'Tek piksel temizliği', 0, 3, 1],
  ],
  dither: [['ditherAmt', 'Noktalama gücü', 0, 100, 5]],
  photo: [
    ['bright', 'Parlaklık', -50, 50, 1],
    ['contrast', 'Kontrast', -50, 50, 1],
    ['sat', 'Doygunluk', -100, 100, 5],
    ['warm', 'Sıcaklık', -50, 50, 1],
  ],
  palette: [['colors', 'Renk sayısı', 2, 64, 1]],
};

const STYLES = {
  'Dengeli': { size: 160, colors: 32, palette: 'auto', dither: 'none', cleanup: 1, smooth: 35, outline: 0 },
  'Retro': { size: 64, colors: 16, palette: 'auto', dither: 'none', cleanup: 1, smooth: 25, outline: 20 },
  'Detaylı': { size: 208, colors: 48, palette: 'auto', dither: 'none', cleanup: 1, smooth: 30, outline: 0 },
  'El konsolu': { size: 112, palette: 'gameboy', dither: 'bayer', ditherAmt: 70, smooth: 40, outline: 0 },
};

const PALETTES = {
  portrait: ['Portre 24', '1b1420 3a2430 5e3440 8a4a4c b06a5c cf8f78 e6b299 f6d3bd fdebdc 7a2f45 b8475c e07a80 4a3324 7a5433 ab8048 d6ad68 f0d69a 26343f 4a6470 84a0a6 c3d1cf 3f4a35 7c8a5c ffffff'],
  // Hand-picked to evoke the game's look; there is no official published palette.
  stardew: ['Stardew Valley tarzı', '17131c 2a2530 403a46 151152 2b2350 3b2a5c 5b2b2a 6b3710 8a4b1f b5672c dda059 f2c077 ffe2a8 fff6d8 8c4a3c c9785a eea882 ffd0ae b52121 e0503a f28a3c ffd921 1f4a3a 2f7a3a 5aa83a 9bd048 d6e86a 1f5f8b 2f93c8 59c9f1 b5ecf5 6a3d8f a765b8 e08cb8 5a5568 948ea0 cfc8c8'],
  pico8: ['PICO-8', '000000 1d2b53 7e2553 008751 ab5236 5f574f c2c3c7 fff1e8 ff004d ffa300 ffec27 00e436 29adff 83769c ff77a8 ffccaa'],
  sweetie: ['Sweetie 16', '1a1c2c 5d275d b13e53 ef7d57 ffcd75 a7f070 38b764 257179 29366f 3b5dc9 41a6f6 73eff7 f4f4f4 94b0c2 566c86 333c57'],
  endesga: ['Endesga 32', 'be4a2f d77643 ead4aa e4a672 b86f50 733e39 3e2731 a22633 e43b44 f77622 feae34 fee761 63c74d 3e8948 265c42 193c3e 124e89 0099db 2ce8f5 ffffff c0cbdc 8b9bb4 5a6988 3a4466 262b44 181425 ff0044 68386c b55088 f6757a e8b796 c28569'],
  gameboy: ['El konsolu yeşili', '0f380f 306230 8bac0f 9bbc0f'],
  gray: ['Gri tonlar', '101010 383838 606060 8a8a8a b4b4b4 dadada fafafa'],
};

/* ---------- State ---------- */

let S = { ...DEFAULTS };
let photo = null;          // canvas with the loaded photo
let photoBlob = null;      // original file, kept for the autosave
let geom = { rot: 0, flip: false, crop: null };
let source = null;         // canvas after rotate/flip/crop
let doc = null;            // { w, h, pix, pal: [{ base, color }] }
let active = 0, tool = 'hand', brush = 1, showGrid = false, comparing = false;
let touched = false;       // hand edits since the last conversion
let undoStack = [], redoStack = [];
let hints = null;          // { w, h, data } cutout corrections: 1 = person, 2 = background
let segRev = 0;            // bumped whenever the cutout must be recomputed

const view = { scale: 1, x: 0, y: 0 };
const canvas = $('#view'), ctx = canvas.getContext('2d');
const art = document.createElement('canvas'), artCtx = art.getContext('2d');

/* ---------- Colour helpers ---------- */

const hexToRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const rgbToHex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
const parseHexList = text => [...new Set((text.match(/\b[0-9a-f]{6}\b/gi) || []).map(h => '#' + h.toLowerCase()))];

function nearestColor(hex, list) {
  const [r, g, b] = hexToRgb(hex);
  let best = 0, bd = Infinity;
  list.forEach((p, i) => {
    const [R, G, B] = hexToRgb(p.color);
    const d = 2 * (r - R) ** 2 + 4 * (g - G) ** 2 + 3 * (b - B) ** 2;
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

/* ---------- Photo loading and geometry ---------- */

async function openFile(blob) {
  if (!blob) return;
  let bmp;
  try {
    bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    toast('Bu dosya açılamadı. JPG, PNG veya WebP dene.');
    return;
  }
  photo = bitmapToCanvas(bmp);
  photoBlob = blob;
  geom = { rot: 0, flip: false, crop: null };
  if (S.palette === 'custom') S.palette = 'auto';
  doc = null; undoStack = []; redoStack = []; touched = false;
  setTool('hand');
  buildSource();
  syncControls();
  requestConvert();
}

function bitmapToCanvas(bmp) {
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c;
}

function rotatedPhoto() {
  const odd = geom.rot % 2;
  const c = document.createElement('canvas');
  c.width = odd ? photo.height : photo.width;
  c.height = odd ? photo.width : photo.height;
  const g = c.getContext('2d');
  g.translate(c.width / 2, c.height / 2);
  if (geom.flip) g.scale(-1, 1);
  g.rotate(geom.rot * Math.PI / 2);
  g.drawImage(photo, -photo.width / 2, -photo.height / 2);
  return c;
}

function buildSource() {
  source = croppedPhoto();
  clearHints();
}

function clearHints() {
  const k = 192 / Math.max(source.width, source.height);
  const w = Math.max(1, Math.round(source.width * k)), h = Math.max(1, Math.round(source.height * k));
  hints = { w, h, data: new Uint8Array(w * h) };
  segRev++;
}

function croppedPhoto() {
  const full = rotatedPhoto();
  const r = geom.crop;
  if (!r) return full;
  const c = document.createElement('canvas');
  c.width = Math.max(8, Math.round(r.w * full.width));
  c.height = Math.max(8, Math.round(r.h * full.height));
  c.getContext('2d').drawImage(full, -Math.round(r.x * full.width), -Math.round(r.y * full.height));
  return c;
}

/* ---------- Conversion ---------- */

const worker = new Worker('js/engine.js');
let jobId = 0, running = false, queued = false;

function requestConvert() {
  if (!source) return;
  if (running) { queued = true; return; }
  running = true;
  $('#busy').hidden = false;

  const k = S.size / Math.max(source.width, source.height);
  const w = Math.max(1, Math.round(source.width * k));
  const h = Math.max(1, Math.round(source.height * k));
  const s = clamp(Math.floor(1024 / S.size), 4, 10);
  const buf = samplePixels(w * s, h * s);
  const seg = S.cutout ? { rev: segRev, w: hints.w, h: hints.h, buf: samplePixels(hints.w, hints.h), hints: hints.data } : null;

  let fixed = null;
  if (S.palette === 'custom' && doc) fixed = doc.pal.map(p => hexToRgb(p.base));
  else if (PALETTES[S.palette]) fixed = parseHexList(PALETTES[S.palette][1]).map(hexToRgb);
  worker.postMessage({ id: ++jobId, w, h, s, buf, seg, opts: { ...S, fixed } }, [buf]);
}

function samplePixels(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data.buffer;
}

function finishJob() {
  running = false;
  $('#busy').hidden = true;
  if (queued) { queued = false; requestConvert(); return true; }
  return false;
}

worker.onmessage = ({ data }) => {
  if (data.id !== jobId || !source) { finishJob(); return; }
  if (data.error) { finishJob(); toast('Dönüştürme başarısız: ' + data.error); return; }

  const keep = S.palette === 'custom' && doc && doc.pal.length === data.palette.length;
  const pal = keep ? doc.pal : data.palette.map(c => ({ base: rgbToHex(c), color: rgbToHex(c) }));
  if (touched && doc) {
    pushUndo();
    toast('Yeniden dönüştürüldü, elle çizimlerin silindi.', 'Geri al', undo);
  }
  const resized = !doc || doc.w !== data.w || doc.h !== data.h;
  doc = { w: data.w, h: data.h, pix: data.idx, pal };
  stroke = null; touched = false;
  active = Math.min(active, pal.length - 1);
  document.body.classList.remove('empty');
  if (resized) { resizeView(); fitView(); }
  refresh();
  finishJob();
};
worker.onerror = () => { finishJob(); toast('Dönüştürme motoru yüklenemedi. Sayfayı yenile.'); };

/* ---------- Undo ---------- */

const snapshot = () => ({ w: doc.w, h: doc.h, pix: doc.pix.slice(), pal: doc.pal.map(p => ({ ...p })), palette: S.palette });

function pushUndo() {
  undoStack.push(snapshot());
  if (undoStack.length > 60) undoStack.shift();
  redoStack = [];
}

function restore(from, to) {
  if (!from.length || !doc) return;
  to.push(snapshot());
  const s = from.pop();
  const resized = s.w !== doc.w || s.h !== doc.h;
  doc = { w: s.w, h: s.h, pix: s.pix, pal: s.pal };
  S.palette = s.palette;
  stroke = null; touched = true;
  active = Math.min(active, doc.pal.length - 1);
  if (resized) fitView();
  syncControls();
  refresh();
}
const undo = () => restore(undoStack, redoStack);
const redo = () => restore(redoStack, undoStack);

/* ---------- Drawing the view ---------- */

function paintArt() {
  if (art.width !== doc.w || art.height !== doc.h) { art.width = doc.w; art.height = doc.h; }
  artCtx.putImageData(renderPixels(), 0, 0);
}

function renderPixels() {
  const img = new ImageData(doc.w, doc.h);
  const px = new Uint32Array(img.data.buffer);
  const lut = doc.pal.map(p => { const [r, g, b] = hexToRgb(p.color); return (255 << 24 | b << 16 | g << 8 | r) >>> 0; });
  for (let i = 0; i < px.length; i++) px[i] = doc.pix[i] === EMPTY ? 0 : lut[doc.pix[i]];
  return img;
}

let frame = 0;
function draw() { if (!frame) frame = requestAnimationFrame(drawNow); }

function drawNow() {
  frame = 0;
  const dpr = devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!doc) return;
  const x = Math.round(view.x * dpr), y = Math.round(view.y * dpr);
  const w = Math.round(doc.w * view.scale * dpr), h = Math.round(doc.h * view.scale * dpr);
  if (comparing && source) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(source, x, y, w, h);
    return;
  }
  ctx.fillStyle = checker();
  ctx.fillRect(x, y, w, h);
  const hinting = tool === 'keep' || tool === 'drop';
  if (hinting && source) { // show what was removed, so it can be painted back
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = 0.4;
    ctx.drawImage(source, x, y, w, h);
    ctx.globalAlpha = 1;
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(art, x, y, w, h);
  if (hinting) ctx.drawImage(hintOverlay(), x, y, w, h);
  if (showGrid && view.scale >= 5) {
    ctx.beginPath();
    for (let i = 0; i <= doc.w; i++) { const p = Math.round(x + i * w / doc.w) + 0.5; ctx.moveTo(p, y); ctx.lineTo(p, y + h); }
    for (let i = 0; i <= doc.h; i++) { const p = Math.round(y + i * h / doc.h) + 0.5; ctx.moveTo(x, p); ctx.lineTo(x + w, p); }
    ctx.strokeStyle = 'rgba(128,128,128,.45)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function hintOverlay() {
  const c = document.createElement('canvas');
  c.width = hints.w; c.height = hints.h;
  const img = new ImageData(hints.w, hints.h), px = new Uint32Array(img.data.buffer);
  hints.data.forEach((v, i) => { if (v) px[i] = v === 1 ? 0x8c50c828 : 0x8c3c28e6; }); // ABGR green / red
  c.getContext('2d').putImageData(img, 0, 0);
  return c;
}

let checkerPattern;
function checker() {
  if (!checkerPattern) {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 16, 16);
    g.fillStyle = '#ccc'; g.fillRect(0, 0, 8, 8); g.fillRect(8, 8, 8, 8);
    checkerPattern = ctx.createPattern(c, 'repeat');
  }
  return checkerPattern;
}

function resizeView() {
  const dpr = devicePixelRatio || 1, r = canvas.getBoundingClientRect();
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

function fitView() {
  if (!doc) return;
  const r = canvas.getBoundingClientRect();
  view.scale = Math.min(r.width / doc.w, r.height / doc.h) * 0.94;
  view.x = (r.width - doc.w * view.scale) / 2;
  view.y = (r.height - doc.h * view.scale) / 2;
  draw();
}

function zoomAt(px, py, factor) {
  const next = clamp(view.scale * factor, 0.5, 80), k = next / view.scale;
  view.x = px - (px - view.x) * k;
  view.y = py - (py - view.y) * k;
  view.scale = next;
  draw();
}

new ResizeObserver(() => { resizeView(); if (doc) fitView(); }).observe($('#stage'));

/* ---------- Editing tools ---------- */

let stroke = null;       // { last: [x, y] } while drawing
let hintStroke = null;   // { last, before } while marking person/background
let panFrom = null;
const pointers = new Map();
let pinch = null, spaceDown = false;

const localPoint = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const toPixel = ([x, y]) => [Math.floor((x - view.x) / view.scale), Math.floor((y - view.y) / view.scale)];
const inside = (x, y) => x >= 0 && y >= 0 && x < doc.w && y < doc.h;

function stamp(x, y, value) {
  const o = Math.floor((brush - 1) / 2);
  for (let dy = 0; dy < brush; dy++) for (let dx = 0; dx < brush; dx++) {
    const px = x - o + dx, py = y - o + dy;
    if (inside(px, py)) doc.pix[py * doc.w + px] = value;
  }
}

function line(x0, y0, x1, y1, value) {
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    stamp(x0, y0, value);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

function floodFill(x, y, value) {
  const from = doc.pix[y * doc.w + x];
  if (from === value) return false;
  const stack = [y * doc.w + x];
  while (stack.length) {
    const c = stack.pop();
    if (doc.pix[c] !== from) continue;
    doc.pix[c] = value;
    const cx = c % doc.w;
    if (cx > 0) stack.push(c - 1);
    if (cx < doc.w - 1) stack.push(c + 1);
    if (c >= doc.w) stack.push(c - doc.w);
    if (c < doc.pix.length - doc.w) stack.push(c + doc.w);
  }
  return true;
}

function markHint(from, to) {
  const k = hints.w / (doc.w * view.scale); // screen pixels to hint cells
  const r = Math.max(0.7, 11 * k), value = tool === 'keep' ? 1 : 2;
  const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) * k) + 1;
  for (let i = 0; i <= steps; i++) {
    const cx = (from[0] + (to[0] - from[0]) * i / steps - view.x) * k;
    const cy = (from[1] + (to[1] - from[1]) * i / steps - view.y) * k;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(hints.h - 1, cy + r); y++)
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(hints.w - 1, cx + r); x++)
        if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) hints.data[y * hints.w + x] = value;
  }
  draw();
}

function useTool(pt) {
  if (tool === 'keep' || tool === 'drop') {
    hintStroke = { last: pt, before: hints.data.slice() };
    markHint(pt, pt);
    return;
  }
  const [x, y] = toPixel(pt);  if (tool === 'pencil' || tool === 'eraser') {
    pushUndo();
    stroke = { last: [x, y] };
    stamp(x, y, tool === 'eraser' ? EMPTY : active);
    paintArt(); draw();
  } else if (inside(x, y)) {
    if (tool === 'bucket') {
      if (doc.pix[y * doc.w + x] === active) return;
      pushUndo();
      floodFill(x, y, active);
      markEdited();
    } else if (tool === 'picker') {
      const v = doc.pix[y * doc.w + x];
      if (v !== EMPTY) selectColor(v);
    }
  }
}

function markEdited() { touched = true; refresh(); }

canvas.addEventListener('pointerdown', e => {
  if (!doc) return;
  canvas.setPointerCapture(e.pointerId);
  const pt = localPoint(e);
  pointers.set(e.pointerId, pt);
  if (pointers.size === 2) {
    // A second finger means zoom: take back whatever the first finger just drew.
    if (stroke) { doc.pix = undoStack.pop().pix; stroke = null; paintArt(); draw(); }
    if (hintStroke) { hints.data = hintStroke.before; hintStroke = null; draw(); }
    panFrom = null;
    pinch = pinchState();
  } else if (pointers.size === 1) {
    if (tool === 'hand' || spaceDown || e.button === 1) panFrom = pt;
    else if (e.button === 0) useTool(pt);
  }
});

function pinchState() {
  const [a, b] = [...pointers.values()];
  return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 };
}

canvas.addEventListener('pointermove', e => {
  if (!pointers.has(e.pointerId) || !doc) return;
  const pt = localPoint(e);
  pointers.set(e.pointerId, pt);
  if (pinch && pointers.size >= 2) {
    const now = pinchState();
    view.x += now.x - pinch.x; view.y += now.y - pinch.y;
    zoomAt(now.x, now.y, now.d / pinch.d);
    pinch = now;
  } else if (panFrom) {
    view.x += pt[0] - panFrom[0]; view.y += pt[1] - panFrom[1];
    panFrom = pt; draw();
  } else if (hintStroke) {
    markHint(hintStroke.last, pt);
    hintStroke.last = pt;
  } else if (stroke) {
    const [x, y] = toPixel(pt);
    if (x === stroke.last[0] && y === stroke.last[1]) return;
    line(...stroke.last, x, y, tool === 'eraser' ? EMPTY : active);
    stroke.last = [x, y];
    paintArt(); draw();
  }
});

function endPointer(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pointers.size < 2) pinch = null;
  if (!pointers.size) {
    panFrom = null;
    if (hintStroke) { hintStroke = null; segRev++; requestConvert(); }
    if (stroke) { stroke = null; markEdited(); }
  }
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  if (doc) zoomAt(...localPoint(e), Math.exp(-e.deltaY * 0.0015));
}, { passive: false });

function setTool(name) {
  tool = name;
  $$('[data-tool]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === name));
  canvas.style.cursor = name === 'hand' ? 'grab' : 'crosshair';
  draw();
}
$$('[data-tool]').forEach(b => { b.onclick = () => setTool(b.dataset.tool); });

function setBrush(n) { brush = clamp(n, 1, 8); $('#brush').textContent = brush + 'px'; }
$('#brush').onclick = () => setBrush({ 1: 2, 2: 3, 3: 5, 5: 8 }[brush] || 1);

/* ---------- Palette ---------- */

function selectColor(i) { active = i; renderPalette(); }

function renderPalette() {
  for (const box of [$('#strip'), $('#swatches')]) {
    while (box.children.length > doc.pal.length) box.lastChild.remove();
    while (box.children.length < doc.pal.length) {
      const b = document.createElement('button');
      b.className = 'swatch';
      const i = box.children.length;
      b.onclick = () => { selectColor(i); if (tool === 'hand' && box.id === 'strip') setTool('pencil'); };
      box.append(b);
    }
    doc.pal.forEach((p, i) => {
      const b = box.children[i];
      b.style.background = p.color;
      b.title = p.color;
      b.setAttribute('aria-label', 'Renk ' + p.color);
      b.setAttribute('aria-pressed', i === active);
    });
  }
  const color = doc.pal[active].color;
  $('#colorInput').value = color;
  if (document.activeElement !== $('#hexInput')) $('#hexInput').value = color;
  let used = 0;
  for (const v of doc.pix) if (v === active) used++;
  $('#usage').textContent = used ? `Resmin %${(used / doc.pix.length * 100).toFixed(1).replace('.', ',')} kadarı` : 'Kullanılmıyor';
  $('#delColor').disabled = doc.pal.length < 2;
  $('#addColor').disabled = doc.pal.length >= MAX_COLORS;
}

// After a manual palette change, later conversions must reuse this palette.
function paletteChanged() {
  S.palette = 'custom';
  syncControls();
  markEdited();
  if (running) { queued = true; jobId++; } // the running job used the old palette, drop it
}

let recoloring = false;
function recolor(hex) {
  if (!doc || doc.pal[active].color === hex) return;
  if (!recoloring) { pushUndo(); recoloring = true; }
  doc.pal[active].color = hex; // base stays, so the photo still maps to this slot
  const wasTouched = touched;
  paletteChanged();
  touched = wasTouched;
}
$('#colorInput').oninput = e => recolor(e.target.value);
$('#colorInput').onchange = () => { recoloring = false; };
$('#hexInput').onchange = e => {
  const m = e.target.value.trim().match(/^#?([0-9a-f]{6})$/i);
  if (m) recolor('#' + m[1].toLowerCase());
  else { toast('Renk kodu #c2255c gibi 6 haneli olmalı.'); e.target.value = doc.pal[active].color; }
  recoloring = false;
};

$('#addColor').onclick = () => {
  pushUndo();
  const color = doc.pal[active].color;
  doc.pal.push({ base: color, color });
  active = doc.pal.length - 1;
  paletteChanged();
  toast('Yeni renk eklendi. Renk kutusundan değiştirebilirsin.');
};

$('#delColor').onclick = () => {
  if (doc.pal.length < 2) return;
  pushUndo();
  const [gone] = doc.pal.splice(active, 1);
  const to = nearestColor(gone.color, doc.pal);
  for (let i = 0; i < doc.pix.length; i++) {
    const v = doc.pix[i];
    if (v === EMPTY) continue;
    doc.pix[i] = v === active ? to : v > active ? v - 1 : v;
  }
  active = to;
  paletteChanged();
};

$('#importPal').onclick = () => $('#palFile').click();
$('#palFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const list = parseHexList(await f.text()).slice(0, MAX_COLORS);
  if (list.length < 2) { toast('Dosyada renk bulunamadı. Her satırda bir hex kodu olmalı.'); return; }
  pushUndo();
  // Remap existing pixels so the art stays valid until the new conversion lands.
  const pal = list.map(c => ({ base: c, color: c }));
  const map = doc.pal.map(p => nearestColor(p.color, pal));
  doc.pix = doc.pix.map(v => v === EMPTY ? EMPTY : map[v]);
  doc.pal = pal;
  active = 0;
  paletteChanged();
  touched = false;
  requestConvert();
};
$('#exportPal').onclick = () =>
  download(new Blob([doc.pal.map(p => p.color.slice(1)).join('\n') + '\n'], { type: 'text/plain' }), 'aleina-palet.hex');

/* ---------- Controls ---------- */

for (const box of $$('[data-sliders]')) {
  for (const [key, label, min, max, step] of SLIDERS[box.dataset.sliders]) {
    const el = document.createElement('label');
    el.className = 'slider';
    el.innerHTML = `<span>${label}</span><output></output><input type="range" data-key="${key}" min="${min}" max="${max}" step="${step}">`;
    box.append(el);
  }
}

$('#paletteSelect').innerHTML =
  '<option value="auto">Fotoğraftan otomatik</option>' +
  Object.entries(PALETTES).map(([k, [name]]) => `<option value="${k}">${name}</option>`).join('') +
  '<option value="custom">Benim paletim</option>';

$$('[data-key]').forEach(el => {
  el.addEventListener(el.type === 'range' ? 'input' : 'change', () => {
    const key = el.dataset.key;
    S[key] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
    syncControls();
    requestConvert();
  });
});

function syncControls() {
  $$('[data-key]').forEach(el => {
    const v = S[el.dataset.key];
    if (el.type === 'checkbox') el.checked = v; else el.value = v;
    const out = el.parentElement.querySelector('output');
    if (out) out.textContent = el.dataset.key === 'size' ? v + ' px' : v;
  });
  const enable = (key, on) => {
    const el = $(`[data-key=${key}]`);
    el.disabled = !on;
    el.parentElement.classList.toggle('off', !on);
  };
  $('#cutoutTools').hidden = !S.cutout;
  if (!S.cutout && (tool === 'keep' || tool === 'drop')) setTool('hand');
  enable('colors', S.palette === 'auto');
  enable('ditherAmt', S.dither !== 'none');
  enable('cleanup', S.dither === 'none');
  $$('#styles button').forEach(b =>
    b.setAttribute('aria-pressed', Object.entries(STYLES[b.textContent]).every(([k, v]) => S[k] === v)));
}

for (const name in STYLES) {
  const b = document.createElement('button');
  b.textContent = name;
  b.onclick = () => { Object.assign(S, STYLES[name]); syncControls(); requestConvert(); };
  $('#styles').append(b);
}

function setTab(name) {
  $$('[data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
  $$('[data-panel]').forEach(p => p.classList.toggle('on', p.dataset.panel === name));
}
$$('[data-tab]').forEach(b => { b.onclick = () => setTab(b.dataset.tab); });

$('#open').onclick = $('#open2').onclick = () => $('#file').click();
$('#file').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
$('#undo').onclick = undo;
$('#redo').onclick = redo;
$('#fit').onclick = fitView;
$('#grid').onclick = () => {
  showGrid = !showGrid;
  $('#grid').setAttribute('aria-pressed', showGrid);
  if (showGrid && view.scale < 5) toast('Izgara, yakınlaştırınca görünür.');
  draw();
};
const compare = on => { comparing = on; $('#compare').setAttribute('aria-pressed', on); draw(); };
$('#compare').onpointerdown = e => { e.target.closest('button').setPointerCapture(e.pointerId); compare(true); };
$('#compare').onpointerup = $('#compare').onpointercancel = () => compare(false);
$('#compare').onkeydown = e => { if (e.key === ' ' || e.key === 'Enter') compare(true); };
$('#compare').onkeyup = $('#compare').onblur = () => compare(false);
$('#compare').oncontextmenu = e => e.preventDefault();

$('#resetHints').onclick = () => { clearHints(); draw(); requestConvert(); };

function geometryChanged() { buildSource(); requestConvert(); }
$('#rotate').onclick = () => {
  // With a mirror applied the photo has to turn the other way to look clockwise.
  geom.rot = (geom.rot + (geom.flip ? 3 : 1)) % 4;
  if (geom.crop) { const { x, y, w, h } = geom.crop; geom.crop = { x: 1 - y - h, y: x, w: h, h: w }; }
  geometryChanged();
};
$('#flip').onclick = () => {
  geom.flip = !geom.flip;
  if (geom.crop) geom.crop.x = 1 - geom.crop.x - geom.crop.w;
  geometryChanged();
};
$('#resetPhoto').onclick = () => {
  for (const k of PHOTO_KEYS) S[k] = DEFAULTS[k];
  geom = { rot: 0, flip: false, crop: null };
  syncControls();
  geometryChanged();
};

/* ---------- Crop dialog ---------- */

const cropCanvas = $('#cropCanvas'), cropCtx = cropCanvas.getContext('2d');
const RATIOS = { 'Serbest': 0, '1:1': 1, '4:5': 4 / 5, '3:4': 3 / 4, '9:16': 9 / 16, '16:9': 16 / 9 };
let cropImg = null, box = null, ratio = 0, cropDrag = null, cropW = 0, cropH = 0;

$('#crop').onclick = () => {
  cropImg = rotatedPhoto();
  const k = Math.min(Math.min(innerWidth * 0.96 - 40, 720) / cropImg.width, (innerHeight - 200) / cropImg.height);
  cropW = Math.round(cropImg.width * k); cropH = Math.round(cropImg.height * k);
  const dpr = devicePixelRatio || 1;
  cropCanvas.width = cropW * dpr; cropCanvas.height = cropH * dpr;
  cropCanvas.style.width = cropW + 'px'; cropCanvas.style.height = cropH + 'px';
  const r = geom.crop || { x: 0, y: 0, w: 1, h: 1 };
  box = { x: r.x * cropW, y: r.y * cropH, w: r.w * cropW, h: r.h * cropH };
  setRatio('Serbest', false);
  $('#cropDialog').showModal();
  drawCrop();
};

for (const name in RATIOS) {
  const b = document.createElement('button');
  b.textContent = name;
  b.onclick = () => setRatio(name, true);
  $('#ratios').append(b);
}

function setRatio(name, apply) {
  ratio = RATIOS[name];
  $$('#ratios button').forEach(b => b.setAttribute('aria-pressed', b.textContent === name));
  if (apply && ratio) {
    const w = Math.min(cropW, cropH * ratio), h = w / ratio;
    box = { x: (cropW - w) / 2, y: (cropH - h) / 2, w, h };
  }
  if (apply) drawCrop();
}

function drawCrop() {
  const dpr = devicePixelRatio || 1;
  cropCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  cropCtx.clearRect(0, 0, cropW, cropH);
  cropCtx.drawImage(cropImg, 0, 0, cropW, cropH);
  cropCtx.fillStyle = 'rgba(0,0,0,.6)';
  cropCtx.beginPath();
  cropCtx.rect(0, 0, cropW, cropH);
  cropCtx.rect(box.x, box.y, box.w, box.h);
  cropCtx.fill('evenodd');
  cropCtx.strokeStyle = '#fff'; cropCtx.lineWidth = 2;
  cropCtx.strokeRect(box.x + 1, box.y + 1, box.w - 2, box.h - 2);
  cropCtx.fillStyle = '#fff';
  for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]])
    cropCtx.fillRect(box.x + cx * (box.w - 14), box.y + cy * (box.h - 14), 14, 14);
}

cropCanvas.onpointerdown = e => {
  cropCanvas.setPointerCapture(e.pointerId);
  const x = e.offsetX, y = e.offsetY;
  const corner = [[0, 0], [1, 0], [0, 1], [1, 1]].find(([cx, cy]) =>
    Math.hypot(x - box.x - cx * box.w, y - box.y - cy * box.h) < 30);
  cropDrag = { x, y, corner, start: { ...box } };
};
cropCanvas.onpointermove = e => {
  if (!cropDrag) return;
  const { corner, start: s } = cropDrag;
  if (!corner) {
    box.x = clamp(s.x + e.offsetX - cropDrag.x, 0, cropW - s.w);
    box.y = clamp(s.y + e.offsetY - cropDrag.y, 0, cropH - s.h);
  } else {
    const ax = corner[0] ? s.x : s.x + s.w, ay = corner[1] ? s.y : s.y + s.h; // opposite corner stays put
    const maxW = corner[0] ? cropW - ax : ax, maxH = corner[1] ? cropH - ay : ay;
    let w = clamp(corner[0] ? e.offsetX - ax : ax - e.offsetX, Math.min(32, maxW), maxW);
    let h = clamp(corner[1] ? e.offsetY - ay : ay - e.offsetY, Math.min(32, maxH), maxH);
    if (ratio) { w = Math.min(Math.max(w, h * ratio), maxW, maxH * ratio); h = w / ratio; }
    box = { x: corner[0] ? ax : ax - w, y: corner[1] ? ay : ay - h, w, h };
  }
  drawCrop();
};
cropCanvas.onpointerup = cropCanvas.onpointercancel = () => { cropDrag = null; };
$('#cropCancel').onclick = () => $('#cropDialog').close();
$('#cropApply').onclick = () => {
  const full = box.w > cropW - 1 && box.h > cropH - 1;
  geom.crop = full ? null : { x: box.x / cropW, y: box.y / cropH, w: box.w / cropW, h: box.h / cropH };
  $('#cropDialog').close();
  geometryChanged();
};

/* ---------- Export ---------- */

function exportBlob() {
  const k = +$('#scale').value;
  const c = document.createElement('canvas');
  c.width = doc.w * k; c.height = doc.h * k;
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.drawImage(art, 0, 0, c.width, c.height);
  return new Promise(done => c.toBlob(done, 'image/png'));
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

const fileName = () => `aleina-${doc.w}x${doc.h}-${$('#scale').value}x.png`;
$('#save').onclick = async () => download(await exportBlob(), fileName());
$('#share').onclick = async () => {
  const file = new File([await exportBlob()], fileName(), { type: 'image/png' });
  try { await navigator.share({ files: [file] }); }
  catch (err) { if (err.name !== 'AbortError') toast('Paylaşılamadı. PNG olarak indirebilirsin.'); }
};
$('#share').hidden = !(navigator.canShare && navigator.canShare({ files: [new File([''], 'a.png', { type: 'image/png' })] }));
$('#scale').onchange = updateOutSize;
function updateOutSize() {
  const k = +$('#scale').value;
  $('#outSize').textContent = `Çıktı boyutu: ${doc.w * k} × ${doc.h * k} piksel`;
}

/* ---------- Refresh and autosave ---------- */

function refresh() {
  paintArt();
  draw();
  renderPalette();
  updateOutSize();
  $('#undo').disabled = !undoStack.length;
  $('#redo').disabled = !redoStack.length;
  scheduleSave();
}

function idb(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('aleina', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('work');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('work', mode);
      const req = run(tx.objectStore('work'));
      tx.oncomplete = () => { open.result.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { open.result.close(); reject(tx.error); };
    };
  });
}

let saveTimer = 0;
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 700); }
function saveNow() {
  clearTimeout(saveTimer); saveTimer = 0;
  if (!doc || !photoBlob) return;
  idb('readwrite', st => st.put({ photoBlob, geom, settings: S, doc, touched, hints }, 'last'))
    .catch(err => console.warn('Autosave failed', err));
}
document.addEventListener('visibilitychange', () => { if (document.hidden && saveTimer) saveNow(); });

async function restoreLast() {
  try {
    const last = await idb('readonly', st => st.get('last'));
    if (!last || photo) return;
    const bmp = await createImageBitmap(last.photoBlob, { imageOrientation: 'from-image' });
    if (photo) return;
    photo = bitmapToCanvas(bmp);
    photoBlob = last.photoBlob;
    geom = last.geom;
    S = { ...DEFAULTS, ...last.settings };
    doc = last.doc;
    touched = last.touched;
    buildSource();
    if (last.hints) hints = last.hints;
    document.body.classList.remove('empty');
    syncControls();
    resizeView(); fitView(); refresh();
  } catch (err) { console.warn('Restore failed', err); }
}

/* ---------- Drop, paste, keyboard ---------- */

addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
addEventListener('drop', e => {
  e.preventDefault();
  document.body.classList.remove('drop');
  openFile(e.dataTransfer.files[0]);
});
addEventListener('paste', e => {
  const f = [...e.clipboardData.files].find(f => f.type.startsWith('image/'));
  if (f) openFile(f);
});
addEventListener('keydown', e => {
  if (!doc || $('#cropDialog').open || e.target.matches('input[type=text]')) return;
  const key = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    if (key === 'y') { e.preventDefault(); redo(); }
    return;
  }
  if (key === ' ' && !e.target.matches('button, select, input')) { e.preventDefault(); spaceDown = true; }
  const tools = { h: 'hand', b: 'pencil', e: 'eraser', g: 'bucket', i: 'picker' };
  if (tools[key] && !e.target.matches('select')) setTool(tools[key]);
  if (key === '[') setBrush(brush - 1);
  if (key === ']') setBrush(brush + 1);
  if (key === '0') fitView();
});
addEventListener('keyup', e => { if (e.key === ' ') spaceDown = false; });

/* ---------- Toast, wordmark, install, service worker ---------- */

let toastTimer = 0;
function toast(text, action, run) {
  const el = $('#toast'), b = el.querySelector('button');
  el.querySelector('span').textContent = text;
  b.hidden = !action;
  b.textContent = action || '';
  b.onclick = () => { el.hidden = true; run(); };
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 8000 : 3500);
}

{
  const glyphs = {
    A: ['0110', '1001', '1111', '1001', '1001'], L: ['1000', '1000', '1000', '1000', '1111'],
    E: ['1111', '1000', '1110', '1000', '1111'], I: ['1', '1', '1', '1', '1'],
    N: ['1001', '1101', '1011', '1001', '1001'],
  };
  let x = 0, d = '';
  for (const ch of 'ALEINA') {
    glyphs[ch].forEach((row, y) => [...row].forEach((v, i) => { if (v === '1') d += `M${x + i} ${y}h1v1h-1z`; }));
    x += glyphs[ch][0].length + 1;
  }
  $$('.wordmark').forEach(el => {
    el.innerHTML = `<svg viewBox="0 0 ${x - 1} 5" shape-rendering="crispEdges" aria-hidden="true"><path d="${d}"/></svg>`;
  });
}

let installEvent = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; $('#install').hidden = false; });
addEventListener('appinstalled', () => { $('#install').hidden = true; });
$('#install').onclick = () => { if (installEvent) installEvent.prompt(); };

if ('serviceWorker' in navigator) {
  let reloading = false;
  const offerUpdate = sw => toast('Yeni sürüm hazır.', 'Yenile', () => {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!reloading) { reloading = true; saveNow(); location.reload(); }
    });
    sw.postMessage('activate');
  });
  navigator.serviceWorker.register('sw.js').then(reg => {
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      sw.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(sw);
      });
    });
  }).catch(err => console.warn('Service worker failed', err));
}

setTab('convert');
setTool('hand');
syncControls();
restoreLast();
