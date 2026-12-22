// Pixel art conversion worker. All colour math runs in Oklab so that
// "closest colour" matches what the eye sees.
'use strict';
importScripts('cutout.js');

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// Lightness toe (Ottosson's L_r): plain Oklab exaggerates differences between near-blacks,
// which would waste palette slots on them.
const K1 = 0.206, K2 = 0.03, K3 = (1 + K1) / (1 + K2);
const toe = L => 0.5 * (K3 * L - K1 + Math.sqrt((K3 * L - K1) ** 2 + 4 * K2 * K3 * L));
const toeInv = L => (L * L + K1 * L) / (K3 * (L + K2));

function rgbToLab(r, g, b, out, o) {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  out[o] = toe(Math.max(0, 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s));
  out[o + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[o + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

function labToRgb(Lr, a, b) {
  const L = toeInv(Math.max(0, Lr));
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const enc = v => {
    const c = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(c * 255)));
  };
  return [
    enc(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    enc(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    enc(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

// Each cell is split into two colour clusters and one of them wins, instead of
// averaging everything. Averaging is what makes plain downscaling look blurry.
function reduceCells(rgba, w, h, s, detail) {
  const n = w * h, W = w * s;
  const cells = new Float32Array(n * 3), alpha = new Uint8Array(n);
  const mean = new Float32Array(n * 3);
  const split = new Float32Array(n * 8); // La aa ba shareA, Lb ab bb distance
  const buf = new Float32Array(s * s * 3);

  for (let cy = 0; cy < h; cy++) for (let cx = 0; cx < w; cx++) {
    const c = cy * w + cx;
    let k = 0, lo = 0, hi = 0, mL = 0, mA = 0, mB = 0;
    for (let y = 0; y < s; y++) {
      let p = ((cy * s + y) * W + cx * s) * 4;
      for (let x = 0; x < s; x++, p += 4) {
        if (rgba[p + 3] < 128) continue;
        rgbToLab(rgba[p], rgba[p + 1], rgba[p + 2], buf, k * 3);
        mL += buf[k * 3]; mA += buf[k * 3 + 1]; mB += buf[k * 3 + 2];
        if (buf[k * 3] < buf[lo * 3]) lo = k;
        if (buf[k * 3] > buf[hi * 3]) hi = k;
        k++;
      }
    }
    if (k * 2 < s * s) continue;
    alpha[c] = 1;
    mean[c * 3] = mL / k; mean[c * 3 + 1] = mA / k; mean[c * 3 + 2] = mB / k;

    let A = [buf[lo * 3], buf[lo * 3 + 1], buf[lo * 3 + 2]];
    let B = [buf[hi * 3], buf[hi * 3 + 1], buf[hi * 3 + 2]];
    let share = 0.5;
    for (let it = 0; it < 3; it++) {
      const sa = [0, 0, 0], sb = [0, 0, 0];
      let na = 0, nb = 0;
      for (let i = 0; i < k * 3; i += 3) {
        const L = buf[i], a = buf[i + 1], b = buf[i + 2];
        const da = (L - A[0]) ** 2 + (a - A[1]) ** 2 + (b - A[2]) ** 2;
        const db = (L - B[0]) ** 2 + (a - B[1]) ** 2 + (b - B[2]) ** 2;
        if (da <= db) { sa[0] += L; sa[1] += a; sa[2] += b; na++; }
        else { sb[0] += L; sb[1] += a; sb[2] += b; nb++; }
      }
      if (na) A = sa.map(v => v / na);
      if (nb) B = sb.map(v => v / nb);
      share = na / k;
    }
    const o = c * 8;
    split[o] = A[0]; split[o + 1] = A[1]; split[o + 2] = A[2]; split[o + 3] = share;
    split[o + 4] = B[0]; split[o + 5] = B[1]; split[o + 6] = B[2];
    split[o + 7] = Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
  }

  const around = boxBlur(mean, alpha, w, h);
  for (let c = 0; c < n; c++) {
    if (!alpha[c]) continue;
    const o = c * 8, i = c * 3;
    const dist = q => Math.hypot(split[q] - around[i], split[q + 1] - around[i + 1], split[q + 2] - around[i + 2]);
    // A small cluster can still win if it stands out from its surroundings (eyes, lips, jewellery).
    const scoreA = split[o + 3] + detail * 1.6 * dist(o);
    const scoreB = 1 - split[o + 3] + detail * 1.6 * dist(o + 4);
    const q = scoreA >= scoreB ? o : o + 4;
    let t = Math.min(1, Math.max(0, (split[o + 7] - 0.05) / 0.12));
    t = t * t * (3 - 2 * t);
    for (let j = 0; j < 3; j++) cells[i + j] = mean[i + j] + (split[q + j] - mean[i + j]) * t;
  }
  return { cells, mean, alpha };
}

function boxBlur(src, alpha, w, h) {
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let L = 0, a = 0, b = 0, k = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const c = ny * w + nx;
      if (!alpha[c]) continue;
      L += src[c * 3]; a += src[c * 3 + 1]; b += src[c * 3 + 2]; k++;
    }
    const o = (y * w + x) * 3;
    if (k) { out[o] = L / k; out[o + 1] = a / k; out[o + 2] = b / k; }
  }
  return out;
}

function adjustTone(cells, mean, alpha, o) {
  let gain = 1, lift = 0;
  if (o.autotone) {
    const hist = new Uint32Array(256);
    let total = 0;
    for (let c = 0; c < alpha.length; c++) if (alpha[c]) {
      hist[Math.max(0, Math.min(255, Math.round(cells[c * 3] * 255)))]++; total++;
    }
    let lo = 0, hi = 255;
    for (let s = 0; lo < 255 && (s += hist[lo]) < total * 0.01; lo++);
    for (let s = 0; hi > 0 && (s += hist[hi]) < total * 0.01; hi--);
    lo /= 255; hi /= 255;
    if (hi - lo > 0.05) {
      const full = Math.min(1.8, 0.88 / (hi - lo));
      gain = 1 + (full - 1) * 0.6;
      lift = ((0.08 - lo * full) * 0.6);
    }
  }
  const con = 1 + o.contrast / 100, bri = o.bright / 250;
  const sat = 1 + o.sat / 100, warm = o.warm / 1500;
  for (const px of [cells, mean]) for (let i = 0; i < px.length; i += 3) {
    const L = px[i] * gain + lift;
    px[i] = Math.max(0, Math.min(1, (L - 0.5) * con + 0.5 + bri));
    px[i + 1] = px[i + 1] * sat + warm * 0.4;
    px[i + 2] = px[i + 2] * sat + warm;
  }
}

// Finds eyes, brows, nose and lips without a face detector: small areas that are
// darker or redder than the skin surrounding them. Returns a 0..1 weight per cell.
function featureMap(mean, alpha, w, h, amount) {
  const n = w * h, map = new Float32Array(n);
  if (amount <= 0) return map;
  const W = w + 1, sum = new Float64Array(W * (h + 1) * 4); // integral image: count, L, a, b
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = y * w + x, L = mean[c * 3], a = mean[c * 3 + 1], b = mean[c * 3 + 2];
    const hue = Math.atan2(b, a) * 180 / Math.PI, chroma = Math.hypot(a, b);
    const skin = alpha[c] && L > 0.15 && chroma > 0.025 && chroma < 0.19 && hue > 5 && hue < 80;
    const v = skin ? [1, L, a, b] : [0, 0, 0, 0];
    const o = ((y + 1) * W + x + 1) * 4;
    for (let j = 0; j < 4; j++) sum[o + j] = v[j] + sum[o - 4 + j] + sum[o - W * 4 + j] - sum[o - W * 4 - 4 + j];
  }
  const ramp = (v, lo, hi) => { const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t); };
  for (const part of [0.03, 0.06]) {
    const r = Math.max(2, Math.round(Math.max(w, h) * part));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const c = y * w + x;
      if (!alpha[c]) continue;
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      const box = j => sum[(y1 * W + x1) * 4 + j] - sum[(y0 * W + x1) * 4 + j] - sum[(y1 * W + x0) * 4 + j] + sum[(y0 * W + x0) * 4 + j];
      const k = box(0), density = k / ((x1 - x0) * (y1 - y0));
      if (density < 0.4) continue;
      const dev = Math.max(0, box(1) / k - mean[c * 3]) +
        1.5 * Math.hypot(mean[c * 3 + 1] - box(2) / k, mean[c * 3 + 2] - box(3) / k);
      map[c] = Math.max(map[c], ramp(dev, 0.05, 0.13) * ramp(density, 0.4, 0.7));
    }
  }
  // Grow by one cell so the eye whites and lip edges are covered too.
  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = map[y * w + x];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < w && ny < h) m = Math.max(m, map[ny * w + nx] * 0.85);
    }
    out[y * w + x] = m * Math.min(1, amount * 1.4);
  }
  return out;
}

// Inside features use the true cell colour with extra local contrast instead of
// the flattened one, so their shape stays readable.
function restoreFeatures(cells, mean, alpha, features, w, h, amount) {
  const blur = boxBlur(boxBlur(mean, alpha, w, h), alpha, w, h);
  for (let c = 0; c < features.length; c++) {
    const f = features[c];
    if (!f || !alpha[c]) continue;
    for (let j = c * 3; j < c * 3 + 3; j++) {
      const d = Math.max(-0.15, Math.min(0.15, (mean[j] - blur[j]) * amount * 0.9));
      cells[j] += (mean[j] + d - cells[j]) * f;
    }
    cells[c * 3] = Math.max(0, Math.min(1, cells[c * 3]));
  }
}

// Edge-preserving smoothing: flattens skin/wall noise, keeps contours.
function bilateral(src, alpha, w, h, amount) {
  if (amount <= 0) return src;
  const out = new Float32Array(src.length);
  const range = 2 * (0.015 + amount * 0.085) ** 2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    let L = 0, a = 0, b = 0, k = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const c = ny * w + nx;
      if (!alpha[c]) continue;
      const j = c * 3;
      const d = (src[i] - src[j]) ** 2 + (src[i + 1] - src[j + 1]) ** 2 + (src[i + 2] - src[j + 2]) ** 2;
      const g = Math.exp(-(dx * dx + dy * dy) / 4 - d / range);
      L += src[j] * g; a += src[j + 1] * g; b += src[j + 2] * g; k += g;
    }
    if (k) { out[i] = L / k; out[i + 1] = a / k; out[i + 2] = b / k; }
  }
  return out;
}

function sharpen(cells, alpha, w, h, amount) {
  if (amount <= 0) return;
  const blur = boxBlur(cells, alpha, w, h);
  for (let i = 0; i < cells.length; i += 3) {
    const d = Math.max(-0.12, Math.min(0.12, (cells[i] - blur[i]) * amount * 1.5));
    cells[i] = Math.max(0, Math.min(1, cells[i] + d));
  }
}

function outline(cells, alpha, w, h, amount) {
  if (amount <= 0) return;
  const src = cells.slice();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = y * w + x;
    if (!alpha[c]) continue;
    let edge = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h || !alpha[ny * w + nx]) continue;
      edge = Math.max(edge, src[(ny * w + nx) * 3] - src[c * 3]);
    }
    const t = Math.min(1, Math.max(0, (edge - 0.07) / 0.1));
    cells[c * 3] *= 1 - 0.55 * amount * t;
  }
}

const CHROMA = 2; // chroma differences count more, so lips/eyes keep their own colour

function buildPalette(cells, alpha, features, k) {
  const bins = new Map();
  for (let c = 0; c < alpha.length; c++) {
    if (!alpha[c]) continue;
    const L = cells[c * 3], a = cells[c * 3 + 1], b = cells[c * 3 + 2];
    const key = Math.round(L * 40) * 1e6 + (Math.round(a * 60) + 100) * 1e3 + Math.round(b * 60) + 100;
    let e = bins.get(key);
    if (!e) bins.set(key, e = [0, 0, 0, 0]);
    const wt = 1 + 6 * features[c]; // eyes and lips are tiny but need their own colours
    e[0] += L * wt; e[1] += a * wt; e[2] += b * wt; e[3] += wt;
  }
  // Damped weights stop a large plain background from eating the whole palette.
  const pts = [...bins.values()].map(e => ({
    L: e[0] / e[3], a: e[1] / e[3] * CHROMA, b: e[2] / e[3] * CHROMA, w: Math.pow(e[3], 0.6),
  }));
  if (!pts.length) return [[0, 0, 0]];
  const d2 = (p, q) => (p.L - q.L) ** 2 + (p.a - q.a) ** 2 + (p.b - q.b) ** 2;

  let first = pts[0];
  for (const p of pts) if (p.w > first.w) first = p;
  const centers = [{ L: first.L, a: first.a, b: first.b }];
  const near = pts.map(p => d2(p, first));
  while (centers.length < Math.min(k, pts.length)) {
    let best = 0, score = -1;
    pts.forEach((p, i) => { const s = near[i] * p.w; if (s > score) { score = s; best = i; } });
    if (score <= 0) break;
    const q = { L: pts[best].L, a: pts[best].a, b: pts[best].b };
    centers.push(q);
    pts.forEach((p, i) => { near[i] = Math.min(near[i], d2(p, q)); });
  }
  for (let it = 0; it < 14; it++) {
    const sum = centers.map(() => [0, 0, 0, 0]);
    for (const p of pts) {
      let best = 0, bd = Infinity;
      for (let i = 0; i < centers.length; i++) {
        const d = d2(p, centers[i]);
        if (d < bd) { bd = d; best = i; }
      }
      const s = sum[best];
      s[0] += p.L * p.w; s[1] += p.a * p.w; s[2] += p.b * p.w; s[3] += p.w;
    }
    sum.forEach((s, i) => { if (s[3]) centers[i] = { L: s[0] / s[3], a: s[1] / s[3], b: s[2] / s[3] }; });
  }
  centers.sort((p, q) => p.L - q.L);
  const seen = new Set();
  return centers.map(c => labToRgb(c.L, c.a / CHROMA, c.b / CHROMA)).filter(c => {
    const key = c.join();
    return !seen.has(key) && seen.add(key);
  });
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function quantize(cells, alpha, w, h, palette, dither, amount) {
  const k = palette.length;
  const lab = new Float32Array(k * 3);
  palette.forEach((c, i) => rgbToLab(c[0], c[1], c[2], lab, i * 3));
  const dist = (i, j) => (lab[i * 3] - lab[j * 3]) ** 2 +
    ((lab[i * 3 + 1] - lab[j * 3 + 1]) ** 2 + (lab[i * 3 + 2] - lab[j * 3 + 2]) ** 2) * CHROMA * CHROMA;
  const nearest = (L, a, b) => {
    let best = 0, bd = Infinity;
    for (let i = 0; i < k; i++) {
      const d = (L - lab[i * 3]) ** 2 + ((a - lab[i * 3 + 1]) ** 2 + (b - lab[i * 3 + 2]) ** 2) * CHROMA * CHROMA;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  };

  let spacing = 0;
  if (dither === 'bayer' && k > 1) {
    for (let i = 0; i < k; i++) {
      let m = Infinity;
      for (let j = 0; j < k; j++) if (j !== i) m = Math.min(m, dist(i, j));
      spacing += Math.sqrt(m) / k;
    }
  }

  const idx = new Uint8Array(w * h).fill(255);
  const src = dither === 'fs' ? cells.slice() : cells;
  for (let y = 0; y < h; y++) {
    const dir = y % 2 ? -1 : 1;
    for (let n = 0; n < w; n++) {
      const x = dir > 0 ? n : w - 1 - n, c = y * w + x, i = c * 3;
      if (!alpha[c]) continue;
      let L = src[i];
      if (dither === 'bayer') L += ((BAYER[(y % 4) * 4 + x % 4] + 0.5) / 16 - 0.5) * spacing * 1.6 * amount;
      const p = nearest(L, src[i + 1], src[i + 2]);
      idx[c] = p;
      if (dither !== 'fs') continue;
      for (let j = 0; j < 3; j++) {
        const e = Math.max(-0.2, Math.min(0.2, src[i + j] - lab[p * 3 + j])) * amount;
        if (x + dir >= 0 && x + dir < w) src[(c + dir) * 3 + j] += e * 7 / 16;
        if (y + 1 < h) {
          if (x - dir >= 0 && x - dir < w) src[(c + w - dir) * 3 + j] += e * 3 / 16;
          src[(c + w) * 3 + j] += e * 5 / 16;
          if (x + dir >= 0 && x + dir < w) src[(c + w + dir) * 3 + j] += e / 16;
        }
      }
    }
  }
  return { idx, dist };
}

// Stray single pixels are the main thing that makes a conversion look machine-made.
function removeOrphans(idx, w, h, level, dist, features) {
  for (let pass = 0; pass < level; pass++) {
    const src = idx.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const c = y * w + x, me = src[c];
      if (me === 255 || features[c] > 0.35) continue;
      const count = new Map();
      let same = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const v = src[ny * w + nx];
        if (v === me) same++;
        else if (v !== 255) count.set(v, (count.get(v) || 0) + 1);
      }
      if (same > (level > 1 ? 1 : 0)) continue;
      let best = me, bc = 0;
      for (const [v, k] of count) if (k > bc) { bc = k; best = v; }
      if (bc < 2 || (level < 3 && dist(me, best) > 0.05)) continue; // keep deliberate highlights
      idx[c] = best;
    }
  }
}

let maskCache = { rev: -1, mask: null };

self.onmessage = ({ data }) => {
  const { id, w, h, s, opts } = data;
  try {
    const rgba = new Uint8ClampedArray(data.buf);
    if (data.seg) {
      const { rev, w: mw, h: mh, buf, hints } = data.seg;
      if (maskCache.rev !== rev) maskCache = { rev, mask: cutout(new Uint8ClampedArray(buf), mw, mh, hints) };
      applyMask(rgba, w * s, h * s, maskCache.mask, mw, mh);
    }
    const reduced = reduceCells(rgba, w, h, s, opts.detail / 100);
    const alpha = reduced.alpha;
    adjustTone(reduced.cells, reduced.mean, alpha, opts);
    const face = opts.face / 100;
    const features = featureMap(reduced.mean, alpha, w, h, face);
    const cells = bilateral(reduced.cells, alpha, w, h, opts.smooth / 100);
    sharpen(cells, alpha, w, h, opts.sharpen / 100);
    outline(cells, alpha, w, h, opts.outline / 100);
    restoreFeatures(cells, reduced.mean, alpha, features, w, h, face);
    const palette = opts.fixed || buildPalette(cells, alpha, features, opts.colors);
    const { idx, dist } = quantize(cells, alpha, w, h, palette, opts.dither, opts.ditherAmt / 100);
    if (opts.dither === 'none') removeOrphans(idx, w, h, opts.cleanup, dist, features);
    self.postMessage({ id, w, h, idx, palette }, [idx.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
