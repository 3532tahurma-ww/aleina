// Person cutout (GrabCut style): colour models for person and background plus a
// graph cut that prefers to place the border on real edges in the photo.
// Loaded by engine.js, which provides rgbToLab.
'use strict';

const KEEP = 1, DROP = 2; // hint values painted by the user

/* Boykov-Kolmogorov max-flow on an 8-connected grid padded by one cell. */
const TERM = 8, ORPHAN = 9, NONE = -1;

function minCut(W, N, tr, cap) {
  const off = [1, -1, W, -W, W + 1, -W - 1, W - 1, 1 - W]; // d ^ 1 is the opposite direction
  const tree = new Uint8Array(N), parent = new Int8Array(N).fill(NONE);
  const stamp = new Int32Array(N), depth = new Int32Array(N);
  const queued = new Uint8Array(N);
  let queue = [], next = [], time = 0;
  const activate = p => { if (!queued[p]) { queued[p] = 1; next.push(p); } };
  for (let p = 0; p < N; p++) if (tr[p]) {
    tree[p] = tr[p] > 0 ? 1 : 2; parent[p] = TERM; depth[p] = 1; activate(p);
  }

  const orphans = [];
  const orphan = p => { parent[p] = ORPHAN; orphans.push(p); };

  function augment(s, d) {
    const t = s + off[d];
    let flow = cap[s * 8 + d], p, e;
    for (p = s; (e = parent[p]) !== TERM; p += off[e]) flow = Math.min(flow, cap[(p + off[e]) * 8 + (e ^ 1)]);
    flow = Math.min(flow, tr[p]);
    for (p = t; (e = parent[p]) !== TERM; p += off[e]) flow = Math.min(flow, cap[p * 8 + e]);
    flow = Math.min(flow, -tr[p]);

    cap[s * 8 + d] -= flow; cap[t * 8 + (d ^ 1)] += flow;
    for (p = s; (e = parent[p]) !== TERM;) {
      const q = p + off[e];
      cap[p * 8 + e] += flow;
      if (!(cap[q * 8 + (e ^ 1)] -= flow)) orphan(p);
      p = q;
    }
    if (!(tr[p] -= flow)) orphan(p);
    for (p = t; (e = parent[p]) !== TERM;) {
      const q = p + off[e];
      cap[q * 8 + (e ^ 1)] += flow;
      if (!(cap[p * 8 + e] -= flow)) orphan(p);
      p = q;
    }
    if (!(tr[p] += flow)) orphan(p);
  }

  // Distance to the terminal, or Infinity when the branch hangs from an orphan.
  function rooted(q) {
    let d = 0, p = q;
    for (;;) {
      if (stamp[p] === time) { d += depth[p]; break; }
      const e = parent[p];
      d++;
      if (e === TERM) { stamp[p] = time; depth[p] = 1; break; }
      if (e === ORPHAN || e === NONE) return Infinity;
      p += off[e];
    }
    for (let k = d, s = q; stamp[s] !== time; s += off[parent[s]]) { stamp[s] = time; depth[s] = k--; }
    return d;
  }

  function adopt(p) {
    const mine = tree[p];
    let best = NONE, bd = Infinity;
    for (let d = 0; d < 8; d++) {
      const q = p + off[d];
      if (tree[q] !== mine || !(mine === 1 ? cap[q * 8 + (d ^ 1)] : cap[p * 8 + d])) continue;
      const r = rooted(q);
      if (r < bd) { bd = r; best = d; }
    }
    if (best !== NONE) { parent[p] = best; stamp[p] = time; depth[p] = bd + 1; return; }
    for (let d = 0; d < 8; d++) {
      const q = p + off[d];
      if (tree[q] !== mine) continue;
      if (mine === 1 ? cap[q * 8 + (d ^ 1)] : cap[p * 8 + d]) activate(q);
      if (parent[q] < 8 && parent[q] === (d ^ 1)) orphan(q);
    }
    tree[p] = 0; parent[p] = NONE;
  }

  for (;;) {
    if (!queue.length) {
      if (!next.length) break;
      queue = next.reverse(); next = [];
    }
    const p = queue[queue.length - 1];
    let found = -1, dir = 0;
    if (tree[p]) for (let d = 0; d < 8; d++) {
      const q = p + off[d];
      if (!(tree[p] === 1 ? cap[p * 8 + d] : cap[q * 8 + (d ^ 1)])) continue;
      if (!tree[q]) { tree[q] = tree[p]; parent[q] = d ^ 1; stamp[q] = stamp[p]; depth[q] = depth[p] + 1; activate(q); }
      else if (tree[q] !== tree[p]) { found = tree[p] === 1 ? p : q; dir = tree[p] === 1 ? d : d ^ 1; break; }
    }
    if (found < 0) { queue.pop(); queued[p] = 0; continue; }
    time++;
    augment(found, dir);
    while (orphans.length) adopt(orphans.pop());
  }
  return tree; // 1 = source side = person
}

/* Colour model: k-means clusters with diagonal variance. */
function colorModel(px, pick, K = 6) {
  const ids = [];
  for (let c = 0; c < pick.length; c++) if (pick[c]) ids.push(c);
  if (ids.length < K * 4) return null;
  const step = ids.length / K;
  ids.sort((p, q) => px[p * 3] - px[q * 3]);
  let mu = Array.from({ length: K }, (_, i) => { const c = ids[Math.floor((i + 0.5) * step)] * 3; return [px[c], px[c + 1], px[c + 2]]; });
  let stats;
  for (let it = 0; it < 8; it++) {
    stats = mu.map(() => [0, 0, 0, 0, 0, 0, 0]);
    for (const c of ids) {
      const i = c * 3;
      let best = 0, bd = Infinity;
      for (let k = 0; k < K; k++) {
        const d = (px[i] - mu[k][0]) ** 2 + (px[i + 1] - mu[k][1]) ** 2 + (px[i + 2] - mu[k][2]) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      const s = stats[best];
      s[0]++;
      for (let j = 0; j < 3; j++) { s[1 + j] += px[i + j]; s[4 + j] += px[i + j] ** 2; }
    }
    mu = mu.map((m, k) => stats[k][0] ? [1, 2, 3].map(j => stats[k][j] / stats[k][0]) : m);
  }
  return mu.map((m, k) => {
    const n = stats[k][0];
    if (!n) return null;
    const v = [0, 1, 2].map(j => Math.max(0.0004, stats[k][4 + j] / n - m[j] ** 2));
    return { m, v, w: Math.log(n / ids.length) - 0.5 * Math.log(v[0] * v[1] * v[2]) };
  }).filter(Boolean);
}

function cost(model, px, i) {
  let best = Infinity;
  for (const g of model) {
    const e = 0.5 * ((px[i] - g.m[0]) ** 2 / g.v[0] + (px[i + 1] - g.m[1]) ** 2 / g.v[1] + (px[i + 2] - g.m[2]) ** 2 / g.v[2]) - g.w;
    if (e < best) best = e;
  }
  return best;
}

// Guess where the face is: a dense patch of skin colour near the upper middle.
function findFace(px, w, h) {
  const W = w + 1, sum = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3, L = px[i], a = px[i + 1] / 2, b = px[i + 2] / 2;
    const hue = Math.atan2(b, a) * 180 / Math.PI, chroma = Math.hypot(a, b);
    const skin = L > 0.2 && chroma > 0.03 && chroma < 0.17 ? Math.max(0, 1 - Math.abs(hue - 42) / 30) : 0;
    sum[(y + 1) * W + x + 1] = skin + sum[(y + 1) * W + x] + sum[y * W + x + 1] - sum[y * W + x];
  }
  let best = { x: w / 2, y: h * 0.36, r: Math.min(w, h) * 0.2 }, score = 0.12;
  for (const f of [0.09, 0.12, 0.16, 0.2, 0.25]) {
    const r = Math.round(Math.min(w, h) * f), ry = Math.round(r * 1.25);
    for (let y = ry; y < h * 0.7 && y + ry < h; y += 2) for (let x = r; x + r < w; x += 2) {
      const s = sum[(y + ry) * W + x + r] - sum[(y - ry) * W + x + r] - sum[(y + ry) * W + x - r] + sum[(y - ry) * W + x - r];
      const density = s / (4 * r * ry);
      const place = Math.exp(-(((x / w - 0.5) / 0.3) ** 2) - ((y / h - 0.33) / 0.25) ** 2);
      const v = density * place * Math.pow(f, 0.4);
      if (v > score) { score = v; best = { x, y, r }; }
    }
  }
  return growToForehead(px, w, best);
}

// The skin window often covers only the lower face. Follow the skin upwards to the
// hairline and resize, otherwise the hair falls outside the protected head area.
function growToForehead(px, w, face) {
  const { x, y, r } = face, bottom = y + r * 1.25, tops = [];
  for (let cx = Math.round(x - r * 0.4); cx <= x + r * 0.4; cx++) {
    const at = cy => (cy * w + cx) * 3;
    const start = Math.round(y - r * 0.2);
    const light = px[at(start)];
    let top = start, miss = 0;
    for (let cy = start; cy >= 0 && miss < r * 0.75; cy--) { // the gap tolerance steps over eyes and brows
      const i = at(cy);
      const hue = Math.atan2(px[i + 2], px[i + 1]) * 180 / Math.PI;
      const chroma = Math.hypot(px[i + 1], px[i + 2]) / 2;
      if (px[i] > light * 0.6 && chroma > 0.03 && hue > 10 && hue < 62) { top = cy; miss = 0; } else miss++;
    }
    tops.push(top);
  }
  tops.sort((a, b) => a - b);
  const size = Math.max(r, Math.min(r * 1.7, (bottom - tops[tops.length >> 1]) / 2.5));
  return { x, y: bottom - size * 1.25, r: size, body: { y, r } };
}

// Positive inside a rough head-and-shoulders shape, negative outside.
function bodyPrior(x, y, face, h) {
  const { x: cx, y: cy, r } = face;
  // Hair needs extra room above and beside the face.
  const head = (1 - Math.hypot((x - cx) / (r * 1.95), (y - cy) / (r * (y < cy ? 2.25 : 2))));
  const { y: by, r: br } = face.body;
  const drop = (y - by - br * 1.2) / br;
  const half = br * Math.min(2.9, 1.5 + Math.max(0, drop) * 0.8);
  const body = drop > 0 ? 1 - Math.abs(x - cx) / half : -1;
  return Math.max(-1, Math.min(1, Math.max(head, body) * 1.6));
}

function cutout(rgba, w, h, hints) {
  const n = w * h, px = new Float32Array(n * 3), clear = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    rgbToLab(rgba[c * 4], rgba[c * 4 + 1], rgba[c * 4 + 2], px, c * 3);
    px[c * 3 + 1] *= 2; px[c * 3 + 2] *= 2;
    clear[c] = rgba[c * 4 + 3] < 128 ? 1 : 0;
  }
  const face = findFace(px, w, h);
  const prior = new Float32Array(n);
  let mask = new Uint8Array(n);
  const unlike = new Uint8Array(n); // kept by position only; must not teach the person colours
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = y * w + x;
    prior[c] = bodyPrior(x, y, face, h);
    mask[c] = prior[c] > 0.6 ? 1 : 0; // only the safe core teaches the first colour model
  }

  const W = w + 2, N = W * (h + 2), off = [1, -1, W, -W, W + 1, -W - 1, W - 1, 1 - W];
  const shift = [[1, 0], [0, 1], [1, 1], [-1, 1]];
  const diff = (c, e) => (px[c * 3] - px[e * 3]) ** 2 + (px[c * 3 + 1] - px[e * 3 + 1]) ** 2 + (px[c * 3 + 2] - px[e * 3 + 2]) ** 2;
  let total = 0, count = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) { total += diff(y * w + x, y * w + x + 1); count++; }
  const beta = 1 / (2 * total / Math.max(1, count) + 1e-6);
  const edges = new Int32Array(N * 8);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) shift.forEach(([dx, dy], k) => {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || nx >= w || ny >= h) return;
    const p = (y + 1) * W + x + 1, d = k * 2;
    const v = Math.round(100 * (2 + 38 * Math.exp(-beta * diff(y * w + x, ny * w + nx))) / Math.hypot(dx, dy));
    edges[p * 8 + d] = v; edges[(p + off[d]) * 8 + (d ^ 1)] = v;
  });

  for (let round = 0; round < 4; round++) {
    const isFg = new Uint8Array(n), isBg = new Uint8Array(n);
    for (let c = 0; c < n; c++) {
      if (clear[c]) continue;
      const v = hints[c] === KEEP ? 1 : hints[c] === DROP ? 0 : mask[c];
      if (!v) isBg[c] = 1; else if (!unlike[c] || hints[c] === KEEP) isFg[c] = 1;
    }
    const fg = colorModel(px, isFg), bg = colorModel(px, isBg);
    if (!fg || !bg) break;
    const tr = new Int32Array(N);
    for (let c = 0; c < n; c++) {
      const p = (Math.floor(c / w) + 1) * W + c % w + 1;
      if (hints[c] === KEEP) tr[p] = 1e6;
      else if (hints[c] === DROP || clear[c]) tr[p] = -1e6;
      else {
        // Hair often matches a dark or beige wall, so the head area is kept regardless of colour.
        const inHead = prior[c] > 0.4 && c / w < face.y + face.r && Math.abs(c % w - face.x) < face.r * 1.05;
        const raw = cost(bg, px, c * 3) - cost(fg, px, c * 3);
        unlike[c] = raw < -2 ? 1 : 0;
        const color = inHead ? 40 : Math.max(-8, Math.min(8, raw));
        tr[p] = Math.round(100 * (color + prior[c] * 7));
      }
    }
    const tree = minCut(W, N, tr, edges.slice());
    for (let c = 0; c < n; c++) mask[c] = tree[(Math.floor(c / w) + 1) * W + c % w + 1] === 1 ? 1 : 0;
  }
  return cleanMask(mask, hints, w, h);
}

// Drop loose islands and close pinholes, unless the user painted on them.
function cleanMask(mask, hints, w, h) {
  const n = w * h, label = new Int32Array(n).fill(-1), parts = [];
  for (let s = 0; s < n; s++) {
    if (label[s] >= 0) continue;
    const part = { v: mask[s], size: 0, hinted: false }, stack = [s], id = parts.length;
    label[s] = id;
    while (stack.length) {
      const c = stack.pop(), x = c % w;
      part.size++;
      if (hints[c] === (part.v ? KEEP : DROP)) part.hinted = true;
      for (const q of [x ? c - 1 : -1, x < w - 1 ? c + 1 : -1, c - w, c + w])
        if (q >= 0 && q < n && label[q] < 0 && mask[q] === part.v) { label[q] = id; stack.push(q); }
    }
    parts.push(part);
  }
  const biggest = Math.max(0, ...parts.filter(p => p.v).map(p => p.size));
  return mask.map((v, c) => {
    const p = parts[label[c]];
    if (p.hinted) return v;
    return v ? (p.size >= biggest * 0.15 ? 1 : 0) : (p.size < n * 0.003 ? 1 : 0);
  });
}

// Clears every sample outside the mask; the mask is interpolated so the border is smooth.
function applyMask(rgba, W, H, mask, w, h) {
  for (let y = 0; y < H; y++) {
    const v = Math.max(0, Math.min(h - 1, (y + 0.5) * h / H - 0.5)), y0 = Math.floor(v), y1 = Math.min(h - 1, y0 + 1), fy = v - y0;
    for (let x = 0; x < W; x++) {
      const u = Math.max(0, Math.min(w - 1, (x + 0.5) * w / W - 0.5)), x0 = Math.floor(u), x1 = Math.min(w - 1, x0 + 1), fx = u - x0;
      const m = (mask[y0 * w + x0] * (1 - fx) + mask[y0 * w + x1] * fx) * (1 - fy) + (mask[y1 * w + x0] * (1 - fx) + mask[y1 * w + x1] * fx) * fy;
      if (m < 0.5) rgba[(y * W + x) * 4 + 3] = 0;
    }
  }
}
