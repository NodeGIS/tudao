// scripts/restore-test.ts
import sharp2 from "sharp";
import { writeFileSync as writeFileSync2, mkdirSync as mkdirSync2, readFileSync as readFileSync2 } from "node:fs";
import { join as join2, resolve as resolve2 } from "node:path";

// src/main/engine.ts
import * as ort from "onnxruntime-node";
import sharp from "sharp";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomUUID } from "node:crypto";

// src/main/mosaic.ts
var TOL = 6;
var MIN_RUN = 4;
var MAX_RUN = 96;
function gray(rgba, n) {
  const g = new Int16Array(n);
  for (let i = 0; i < n; i++) g[i] = rgba[i * 4] * 2 + rgba[i * 4 + 1] * 5 + rgba[i * 4 + 2] >> 3;
  return g;
}
function periodicRuns(g, W, H, vertical, inside, mark, lens, starts) {
  const lines = vertical ? W : H;
  const len = vertical ? H : W;
  const at = (line, k) => vertical ? k * W + line : line * W + k;
  const runs = [];
  for (let l = 0; l < lines; l++) {
    runs.length = 0;
    let s = 0;
    for (let k = 1; k <= len; k++) {
      if (k === len || Math.abs(g[at(l, k)] - g[at(l, k - 1)]) > TOL) {
        runs.push(s, k - s);
        s = k;
      }
    }
    for (let r2 = 2; r2 < runs.length - 2; r2 += 2) {
      const n = runs[r2 + 1];
      if (n < MIN_RUN || n > MAX_RUN) continue;
      const prev = runs[r2 - 1];
      const next = runs[r2 + 3];
      if (Math.abs(prev - n) > 1 && Math.abs(next - n) > 1) continue;
      const st = runs[r2];
      if (inside && !inside[at(l, st + (n >> 1))]) continue;
      for (let k = st; k < st + n; k++) mark[at(l, k)] = 1;
      lens[n] += 1;
      let h = starts.get(n);
      if (!h) starts.set(n, h = new Float64Array(n));
      h[st % n] += 1;
    }
  }
}
function boxMean(src, w, h, r2) {
  if (r2 < 1) return src.slice();
  const tmp = new Float32Array(w * h);
  const out2 = new Float32Array(w * h);
  const n = 2 * r2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r2; k <= r2; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / n;
      acc += src[row + Math.min(w - 1, x + r2 + 1)] - src[row + Math.max(0, x - r2)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r2; k <= r2; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out2[y * w + x] = acc / n;
      acc += tmp[Math.min(h - 1, y + r2 + 1) * w + x] - tmp[Math.max(0, y - r2) * w + x];
    }
  }
  return out2;
}
function snapToCells(g, W, H, s, px, py, rough) {
  const ox = px - s;
  const oy = py - s;
  const cw = Math.ceil((W - ox) / s);
  const ch = Math.ceil((H - oy) / s);
  const flat = new Uint8Array(cw * ch);
  const on = new Uint8Array(cw * ch);
  const inset = s >= 6 ? 1 : 0;
  for (let j = 0; j < ch; j++) {
    for (let i = 0; i < cw; i++) {
      let lo = 255;
      let hi = 0;
      let inside = 0;
      let n = 0;
      for (let y = Math.max(0, oy + j * s + inset); y < Math.min(H, oy + (j + 1) * s - inset); y++) {
        for (let x = Math.max(0, ox + i * s + inset); x < Math.min(W, ox + (i + 1) * s - inset); x++) {
          const v = g[y * W + x];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
          inside += rough[y * W + x];
          n++;
        }
      }
      if (!n) continue;
      const c = j * cw + i;
      flat[c] = hi - lo <= 10 ? 2 : hi - lo <= 14 ? 1 : 0;
      on[c] = flat[c] && inside > n / 2 ? 1 : 0;
    }
  }
  for (let round = 0; round < 4; round++) {
    const add = [];
    for (let j = 0; j < ch; j++)
      for (let i = 0; i < cw; i++) {
        const c = j * cw + i;
        if (on[c] || flat[c] < (round === 0 ? 1 : 2)) continue;
        if (i > 0 && on[c - 1] || i < cw - 1 && on[c + 1] || j > 0 && on[c - cw] || j < ch - 1 && on[c + cw]) add.push(c);
      }
    for (const c of add) on[c] = 1;
  }
  const out2 = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const j = Math.floor((y - oy) / s);
    for (let x = 0; x < W; x++) if (on[j * cw + Math.floor((x - ox) / s)]) out2[y * W + x] = 1;
  }
  return out2;
}
function findMosaic(rgba, W, H, userMask) {
  const n = W * H;
  const g = gray(rgba, n);
  const hm = new Uint8Array(n);
  const vm = new Uint8Array(n);
  const lens = new Float64Array(MAX_RUN + 1);
  const hStarts = /* @__PURE__ */ new Map();
  const vStarts = /* @__PURE__ */ new Map();
  periodicRuns(g, W, H, false, userMask, hm, lens, hStarts);
  periodicRuns(g, W, H, true, userMask, vm, lens, vStarts);
  let s = 0;
  for (let k = MIN_RUN; k <= MAX_RUN; k++) if (lens[k] * k > (s ? lens[s] * s : 0)) s = k;
  if (!s || lens[s] < 12) return null;
  const phase = (m) => {
    const h = new Float64Array(s);
    for (const k of [s - 1, s, s + 1]) {
      const src = m.get(k);
      if (src) for (let i = 0; i < src.length; i++) h[i % s] += k === s ? src[i] : src[i] * 0.3;
    }
    let best = 0;
    for (let i = 1; i < s; i++) if (h[i] > h[best]) best = i;
    return best;
  };
  const px = phase(hStarts);
  const py = phase(vStarts);
  let region;
  if (userMask) {
    region = userMask;
  } else {
    const both = new Float32Array(n);
    for (let i = 0; i < n; i++) both[i] = hm[i] & vm[i];
    const dens = boxMean(both, W, H, s);
    region = new Uint8Array(n);
    let area = 0;
    for (let i = 0; i < n; i++) if (dens[i] > 0.25) region[i] = 1, area++;
    if (area < s * s * 6) return null;
    region = snapToCells(g, W, H, s, px, py, region);
  }
  let x0 = W;
  let y0 = H;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (region[y * W + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < x0) return null;
  return { s, px, py, region, x0, y0, x1: x1 + 1, y1: y1 + 1 };
}
function sampleGrid(rgba, W, H, m, pad = 2) {
  const { s } = m;
  const ox = m.px + Math.floor((m.x0 - m.px) / s) * s - pad * s;
  const oy = m.py + Math.floor((m.y0 - m.py) / s) * s - pad * s;
  const gw = Math.ceil((m.x1 - ox) / s) + pad;
  const gh = Math.ceil((m.y1 - oy) / s) + pad;
  const rgb = Buffer.alloc(gw * gh * 3);
  const a2 = Math.floor(s / 4);
  const b2 = Math.max(a2 + 1, Math.ceil(s * 3 / 4));
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      let r2 = 0;
      let gg = 0;
      let bb = 0;
      let c = 0;
      for (let y = oy + j * s + a2; y < oy + j * s + b2; y++) {
        const yy = Math.min(H - 1, Math.max(0, y));
        for (let x = ox + i * s + a2; x < ox + i * s + b2; x++) {
          const k = (yy * W + Math.min(W - 1, Math.max(0, x))) * 4;
          r2 += rgba[k];
          gg += rgba[k + 1];
          bb += rgba[k + 2];
          c++;
        }
      }
      const o = (j * gw + i) * 3;
      rgb[o] = r2 / c;
      rgb[o + 1] = gg / c;
      rgb[o + 2] = bb / c;
    }
  }
  return { rgb, gw, gh, ox, oy };
}
function blendBack(rgba, W, H, m, patch, pw, ph, ox, oy) {
  const n = W * H;
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) f[i] = m.region[i];
  const grow = boxMean(f, W, H, Math.max(1, Math.round(m.s / 2)));
  for (let i = 0; i < n; i++) f[i] = grow[i] > 0.02 ? 1 : 0;
  const w = boxMean(f, W, H, Math.max(1, Math.round(m.s / 3)));
  for (let y = Math.max(0, oy); y < Math.min(H, oy + ph); y++) {
    for (let x = Math.max(0, ox); x < Math.min(W, ox + pw); x++) {
      const i = y * W + x;
      const a2 = w[i];
      if (a2 <= 0) continue;
      const p = ((y - oy) * pw + (x - ox)) * 3;
      for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(rgba[i * 4 + c] * (1 - a2) + patch[p + c] * a2);
    }
  }
  return w;
}

// src/main/facerestore.ts
var RESTORE_SIZE = 512;
var TEMPLATE = [
  [0.37691676, 0.46864664],
  [0.62285697, 0.46912813],
  [0.50123859, 0.61331904],
  [0.39308822, 0.725411],
  [0.61150205, 0.72490465]
].map(([x, y]) => [x * RESTORE_SIZE, y * RESTORE_SIZE]);
function alignToTemplate(src) {
  const n = src.length;
  let mx = 0;
  let my = 0;
  let tx = 0;
  let ty = 0;
  for (let i = 0; i < n; i++) {
    mx += src[i][0] / n;
    my += src[i][1] / n;
    tx += TEMPLATE[i][0] / n;
    ty += TEMPLATE[i][1] / n;
  }
  let sxx = 0;
  let sxy = 0;
  let norm = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - mx;
    const y = src[i][1] - my;
    const u = TEMPLATE[i][0] - tx;
    const v = TEMPLATE[i][1] - ty;
    sxx += x * u + y * v;
    sxy += x * v - y * u;
    norm += x * x + y * y;
  }
  const a2 = sxx / norm;
  const b2 = sxy / norm;
  return [a2, -b2, tx - (a2 * mx - b2 * my), b2, a2, ty - (b2 * mx + a2 * my)];
}
function invert(m) {
  const [a2, b2, tx, c, d, ty] = m;
  const det = a2 * d - b2 * c;
  const ia = d / det;
  const ib = -b2 / det;
  const ic = -c / det;
  const id = a2 / det;
  return [ia, ib, -(ia * tx + ib * ty), ic, id, -(ic * tx + id * ty)];
}
function sample(rgba, W, H, x, y, out2) {
  x = Math.min(W - 1, Math.max(0, x));
  y = Math.min(H - 1, Math.max(0, y));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(W - 1, x0 + 1);
  const y1 = Math.min(H - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  for (let c = 0; c < 3; c++) {
    const p00 = rgba[(y0 * W + x0) * 4 + c];
    const p10 = rgba[(y0 * W + x1) * 4 + c];
    const p01 = rgba[(y1 * W + x0) * 4 + c];
    const p11 = rgba[(y1 * W + x1) * 4 + c];
    out2[c] = (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy;
  }
}
function warpFace(rgba, W, H, m) {
  const S = RESTORE_SIZE;
  const inv = invert(m);
  const t2 = new Float32Array(3 * S * S);
  const px = [0, 0, 0];
  for (let v = 0; v < S; v++) {
    for (let u = 0; u < S; u++) {
      sample(rgba, W, H, inv[0] * u + inv[1] * v + inv[2], inv[3] * u + inv[4] * v + inv[5], px);
      for (let c = 0; c < 3; c++) t2[c * S * S + v * S + u] = px[c] / 127.5 - 1;
    }
  }
  return t2;
}
function pasteFace(rgba, W, H, m, face, limit, strength = 1) {
  const S = RESTORE_SIZE;
  const inv = invert(m);
  const corners = [
    [0, 0],
    [S, 0],
    [0, S],
    [S, S]
  ].map(([u, v]) => [inv[0] * u + inv[1] * v + inv[2], inv[3] * u + inv[4] * v + inv[5]]);
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p[0]))));
  const x1 = Math.min(W, Math.ceil(Math.max(...corners.map((p) => p[0]))));
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p[1]))));
  const y1 = Math.min(H, Math.ceil(Math.max(...corners.map((p) => p[1]))));
  const plane = S * S;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const u = m[0] * x + m[1] * y + m[2];
      const v = m[3] * x + m[4] * y + m[5];
      if (u < 0 || v < 0 || u > S - 1 || v > S - 1) continue;
      const dx = (u - S / 2) / (S * 0.42);
      const dy = (v - S * 0.55) / (S * 0.47);
      const r2 = Math.sqrt(dx * dx + dy * dy);
      let a2 = (r2 < 0.8 ? 1 : r2 > 1 ? 0 : (1 - r2) / 0.2) * strength;
      if (limit) a2 *= limit[y * W + x];
      if (a2 <= 0) continue;
      const ux = Math.floor(u);
      const vy = Math.floor(v);
      const fx = u - ux;
      const fy = v - vy;
      const ux1 = Math.min(S - 1, ux + 1);
      const vy1 = Math.min(S - 1, vy + 1);
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        const o = c * plane;
        const val = (face[o + vy * S + ux] * (1 - fx) + face[o + vy * S + ux1] * fx) * (1 - fy) + (face[o + vy1 * S + ux] * (1 - fx) + face[o + vy1 * S + ux1] * fx) * fy;
        const p = Math.max(0, Math.min(255, (val + 1) * 127.5));
        rgba[i + c] = Math.round(rgba[i + c] * (1 - a2) + p * a2);
      }
    }
  }
}

// src/main/restore.ts
function findScratches(gray2, W, H, r2, faces) {
  const n = W * H;
  const k = r2 * 2 + 1;
  const open = rank(rank(gray2, W, H, k, Math.min), W, H, k, Math.max);
  const close = rank(rank(gray2, W, H, k, Math.max), W, H, k, Math.min);
  const bright = new Uint8Array(n);
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    bright[i] = gray2[i] - open[i];
    dark[i] = close[i] - gray2[i];
  }
  const faceAt = new Uint8Array(n);
  faces.slice(0, 250).forEach((f, k2) => {
    const x0 = Math.max(0, Math.floor(f.x - f.w * 0.15));
    const x1 = Math.min(W, Math.ceil(f.x + f.w * 1.15));
    const y0 = Math.max(0, Math.floor(f.y - f.h * 0.25));
    const y1 = Math.min(H, Math.ceil(f.y + f.h * 1.1));
    for (let y = y0; y < y1; y++) faceAt.fill(k2 + 1, y * W + x0, y * W + x1);
  });
  const absHist = new Float64Array(256);
  for (let i = 0; i < n; i++) absHist[Math.max(bright[i], dark[i])]++;
  let mad = 0;
  for (let acc = 0; mad < 255 && (acc += absHist[mad]) < n / 2; mad++) ;
  const floor = Math.max(26, mad * 4);
  let mask = new Uint8Array(n);
  for (const t2 of [floor, floor * 1.3, floor * 1.7, floor * 2.2]) {
    const raw = new Int8Array(n);
    for (let i = 0; i < n; i++) {
      if (bright[i] > t2) raw[i] = 1;
      else if (dark[i] > t2 * 1.3 && !faceAt[i]) raw[i] = -1;
    }
    mask = keepMarks(raw, W, H, r2, faces, faceAt);
    let on = 0;
    for (let i = 0; i < n; i++) on += mask[i];
    if (on < n * 0.03) break;
  }
  return dilate(mask, W, H, r2);
}
function rank(src, W, H, k, pick) {
  const h = k >> 1;
  const tmp = new Uint8Array(W * H);
  const out2 = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let v = src[row + x];
      for (let d = -h; d <= h; d++) {
        const xx = x + d;
        if (xx >= 0 && xx < W) v = pick(v, src[row + xx]);
      }
      tmp[row + x] = v;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let v = tmp[y * W + x];
      for (let d = -h; d <= h; d++) {
        const yy = y + d;
        if (yy >= 0 && yy < H) v = pick(v, tmp[yy * W + x]);
      }
      out2[y * W + x] = v;
    }
  }
  return out2;
}
function keepMarks(m, W, H, r2, faces, faceAt) {
  const out2 = new Uint8Array(W * H);
  const seen = new Uint8Array(W * H);
  const stack = [];
  const comp = [];
  const minArea = Math.max(6, Math.round(r2 * r2 * 0.8));
  const maxWidth = 1.6 * r2 + 1;
  const dustSize = 4 * r2 + 2;
  const kept = [];
  for (let s = 0; s < W * H; s++) {
    if (!m[s] || seen[s]) continue;
    const sign = m[s];
    stack.length = 0;
    comp.length = 0;
    stack.push(s);
    seen[s] = 1;
    let edge = 0;
    let x0 = W;
    let x1 = 0;
    let y0 = H;
    let y1 = 0;
    let face = 0;
    while (stack.length) {
      const i = stack.pop();
      comp.push(i);
      const x = i % W;
      const y = (i - x) / W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (faceAt[i]) face = faceAt[i];
      let border = false;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const j = yy * W + xx;
          if (m[j] !== sign) {
            if (dx === 0 || dy === 0) border = true;
            continue;
          }
          if (!seen[j]) seen[j] = 1, stack.push(j);
        }
      if (border) edge++;
    }
    const area = comp.length;
    if (area < minArea) continue;
    const len = Math.max(x1 - x0, y1 - y0) + 1;
    const width = area / Math.max(1, edge / 2);
    let keep;
    if (face) keep = width <= maxWidth && len >= faces[face - 1].w * 0.35;
    else keep = len <= dustSize || width <= maxWidth && len >= 6 * r2;
    if (keep) kept.push({ px: comp.slice(), cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, len });
  }
  const reach = 8 * r2;
  const cell = /* @__PURE__ */ new Map();
  const key = (gx, gy) => gy * 65536 + gx;
  kept.forEach((c, k) => {
    const id = key(Math.floor(c.cx / reach), Math.floor(c.cy / reach));
    const list = cell.get(id);
    if (list) list.push(k);
    else cell.set(id, [k]);
  });
  for (const c of kept) {
    if (c.len < 15 * r2) {
      let near = 0;
      const gx = Math.floor(c.cx / reach);
      const gy = Math.floor(c.cy / reach);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++)
          for (const k of cell.get(key(gx + dx, gy + dy)) ?? []) {
            const o = kept[k];
            if (o !== c && Math.hypot(o.cx - c.cx, o.cy - c.cy) < reach) near++;
          }
      if (near >= 3) continue;
    }
    for (const i of c.px) out2[i] = 1;
  }
  return out2;
}
function dilate(m, W, H, r2) {
  const tmp = new Uint8Array(W * H);
  const out2 = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    let last = -1e9;
    for (let x = 0; x < W; x++) {
      if (m[y * W + x]) last = x;
      if (x - last <= r2) tmp[y * W + x] = 1;
    }
    last = 1e9;
    for (let x = W - 1; x >= 0; x--) {
      if (m[y * W + x]) last = x;
      if (last - x <= r2) tmp[y * W + x] = 1;
    }
  }
  for (let x = 0; x < W; x++) {
    let last = -1e9;
    for (let y = 0; y < H; y++) {
      if (tmp[y * W + x]) last = y;
      if (y - last <= r2) out2[y * W + x] = 1;
    }
    last = 1e9;
    for (let y = H - 1; y >= 0; y--) {
      if (tmp[y * W + x]) last = y;
      if (last - y <= r2) out2[y * W + x] = 1;
    }
  }
  return out2;
}
function autoColor(rgba, W, H) {
  const n = W * H;
  const lut = [];
  for (let c = 0; c < 3; c++) {
    const hist = new Float64Array(256);
    for (let i = 0; i < n; i++) hist[rgba[i * 4 + c]]++;
    let acc = 0;
    let lo = 0;
    while (lo < 255 && (acc += hist[lo]) < n * 5e-3) lo++;
    acc = 0;
    let hi = 255;
    while (hi > 0 && (acc += hist[hi]) < n * 5e-3) hi--;
    if (hi - lo < 64) {
      const mid = (hi + lo) / 2;
      lo = Math.max(0, mid - 32);
      hi = Math.min(255, mid + 32);
    }
    const t2 = new Uint8Array(256);
    for (let v = 0; v < 256; v++) t2[v] = Math.max(0, Math.min(255, Math.round((v - lo) / (hi - lo) * 255)));
    lut.push(t2);
  }
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) rgba[i * 4 + c] = lut[c][rgba[i * 4 + c]];
}

// src/main/idphoto.ts
var YUNET_SIZE = 640;
var STRIDES = [8, 16, 32];
function decodeYunet(out2, k, minScore = 0.6) {
  const faces = [];
  for (const s of STRIDES) {
    const cols = YUNET_SIZE / s;
    const cls = out2[`cls_${s}`];
    const obj = out2[`obj_${s}`];
    const box = out2[`bbox_${s}`];
    const kps = out2[`kps_${s}`];
    const n = cols * cols;
    for (let i = 0; i < n; i++) {
      const c = Math.min(1, Math.max(0, cls[i]));
      const o = Math.min(1, Math.max(0, obj[i]));
      const score = Math.sqrt(c * o);
      if (score < minScore) continue;
      const r2 = Math.floor(i / cols);
      const col = i % cols;
      const cx = (col + box[i * 4]) * s;
      const cy = (r2 + box[i * 4 + 1]) * s;
      const w = Math.exp(box[i * 4 + 2]) * s;
      const h = Math.exp(box[i * 4 + 3]) * s;
      const lm = [];
      for (let j = 0; j < 5; j++) lm.push([(kps[i * 10 + j * 2] + col) * s * k, (kps[i * 10 + j * 2 + 1] + r2) * s * k]);
      const [e1, e2] = lm[0][0] < lm[1][0] ? [lm[0], lm[1]] : [lm[1], lm[0]];
      const [m1, m2] = lm[3][0] < lm[4][0] ? [lm[3], lm[4]] : [lm[4], lm[3]];
      faces.push({ x: (cx - w / 2) * k, y: (cy - h / 2) * k, w: w * k, h: h * k, score, eyeL: e1, eyeR: e2, nose: lm[2], mouthL: m1, mouthR: m2 });
    }
  }
  faces.sort((a2, b2) => b2.score - a2.score);
  const kept = [];
  for (const f of faces) {
    if (kept.every((g) => iou(f, g) < 0.3)) kept.push(f);
  }
  return kept;
}
function iou(a2, b2) {
  const x1 = Math.max(a2.x, b2.x);
  const y1 = Math.max(a2.y, b2.y);
  const x2 = Math.min(a2.x + a2.w, b2.x + b2.w);
  const y2 = Math.min(a2.y + a2.h, b2.y + b2.h);
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return i / (a2.w * a2.h + b2.w * b2.h - i);
}
function rotPt(p, deg, c, d) {
  const a2 = deg * Math.PI / 180;
  const x = p[0] - c[0];
  const y = p[1] - c[1];
  return [Math.cos(a2) * x - Math.sin(a2) * y + d[0], Math.sin(a2) * x + Math.cos(a2) * y + d[1]];
}
function boxBlur(src, w, h, r2) {
  if (r2 < 1) return src.slice();
  const tmp = new Float32Array(w * h);
  const out2 = new Float32Array(w * h);
  const n = 2 * r2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r2; k <= r2; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / n;
      acc += src[row + Math.min(w - 1, x + r2 + 1)] - src[row + Math.max(0, x - r2)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r2; k <= r2; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out2[y * w + x] = acc / n;
      acc += tmp[Math.min(h - 1, y + r2 + 1) * w + x] - tmp[Math.max(0, y - r2) * w + x];
    }
  }
  return out2;
}
function decontaminate(rgba, W, H, scale) {
  const n = W * H;
  const A = new Float32Array(n);
  const I = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    A[i] = rgba[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) I[c][i] = rgba[i * 4 + c] / 255;
  }
  let F = I.map((p) => p.slice());
  let B = I.map((p) => p.slice());
  for (const r2 of [Math.max(4, Math.round(90 * scale)), Math.max(2, Math.round(6 * scale))]) {
    const bA = boxBlur(A, W, H, r2);
    const inv = new Float32Array(n);
    for (let i = 0; i < n; i++) inv[i] = 1 - A[i];
    const bInv = boxBlur(inv, W, H, r2);
    const nF = [];
    const nB = [];
    for (let c = 0; c < 3; c++) {
      const fa = new Float32Array(n);
      const bb = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        fa[i] = F[c][i] * A[i];
        bb[i] = B[c][i] * inv[i];
      }
      const bF = boxBlur(fa, W, H, r2);
      const bB = boxBlur(bb, W, H, r2);
      const f = new Float32Array(n);
      const b2 = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const fb = bF[i] / (bA[i] + 1e-5);
        const bg = bB[i] / (bInv[i] + 1e-5);
        const a2 = A[i];
        f[i] = Math.min(1, Math.max(0, fb + a2 * (I[c][i] - a2 * fb - (1 - a2) * bg)));
        b2[i] = Math.min(1, Math.max(0, bg + (1 - a2) * (I[c][i] - a2 * fb - (1 - a2) * bg)));
      }
      nF.push(f);
      nB.push(b2);
    }
    F = nF;
    B = nB;
  }
  for (let i = 0; i < n; i++) {
    const a2 = rgba[i * 4 + 3];
    if (a2 === 0 || a2 === 255) continue;
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(F[c][i] * 255);
  }
}
function crownY(alpha, W, H, face, chin) {
  const eyeY = (face.eyeL[1] + face.eyeR[1]) / 2;
  const ec = Math.max(1, chin - eyeY);
  const cx = face.x + face.w / 2;
  const a2 = Math.max(0, Math.round(cx - face.w * 0.3));
  const b2 = Math.min(W - 1, Math.round(cx + face.w * 0.3));
  const need = Math.max(2, (b2 - a2 + 1) * 0.25);
  const hi = Math.max(0, Math.round(eyeY - ec * 1.5));
  const lo = Math.round(eyeY - ec * 0.8);
  let y = Math.min(H - 1, Math.round(eyeY));
  for (; y > 0; y--) {
    let n = 0;
    for (let x = a2; x <= b2; x++) if (alpha[(y - 1) * W + x] > 128) n++;
    if (n < need) break;
    if (y < hi) break;
  }
  if (y >= hi && y <= lo) return { y, guessed: false };
  return { y: Math.max(0, Math.round(eyeY - ec * 1.1)), guessed: true };
}

// src/main/engine.ts
var IMAGENET_MEAN = [0.485, 0.456, 0.406];
var IMAGENET_STD = [0.229, 0.224, 0.225];
var MATTING = {
  birefnet: { file: "birefnet-general-lite.onnx", size: 1024, std: IMAGENET_STD, sigmoid: true, gpu: false },
  isnet: { file: "isnet-general-use.onnx", size: 1024, std: [1, 1, 1], sigmoid: false, gpu: true },
  human: { file: "u2net-human-seg.onnx", size: 320, std: IMAGENET_STD, sigmoid: false, gpu: true }
};
var LAMA_SIZE = 512;
var SAM_ENCODER = "sam2/vision_encoder.onnx";
var SAM_DECODER = "sam2/prompt_encoder_mask_decoder.onnx";
var SAM_SIZE = 1024;
var SAM_MASK = 256;
var OCR_DET = "ocr-det.onnx";
var FACE_DET = "face-yunet.onnx";
var FACE_RESTORE = "face-restore-gfpgan.onnx";
var Engine = class {
  modelsDir;
  binDir;
  sessions = /* @__PURE__ */ new Map();
  gpuOk = null;
  decoded = null;
  mattes = /* @__PURE__ */ new Map();
  samEmb = null;
  samMasks = /* @__PURE__ */ new Map();
  constructor(modelsDir, binDir) {
    this.modelsDir = resolve(modelsDir);
    this.binDir = resolve(binDir);
  }
  info() {
    const has = (f) => existsSync(join(this.modelsDir, f));
    return {
      device: this.gpuOk === false ? "cpu" : "gpu",
      models: {
        birefnet: has(MATTING.birefnet.file),
        isnet: has(MATTING.isnet.file),
        human: has(MATTING.human.file),
        lama: has("lama.onnx"),
        sam: has(SAM_ENCODER) && has(SAM_DECODER),
        ocr: has(OCR_DET),
        face: has(FACE_DET),
        faceRestore: has(FACE_RESTORE),
        upscale: existsSync(this.esrganExe())
      }
    };
  }
  // Load a model on the GPU (DirectML), falling back to CPU. Loads are shared, so a warm-up
  // and a real request for the same model never load it twice. Keeps at most 5 models in memory.
  session(file, gpu) {
    const cached = this.sessions.get(file);
    if (cached) {
      this.sessions.delete(file);
      this.sessions.set(file, cached);
      return cached;
    }
    const p = this.load(file, gpu);
    this.sessions.set(file, p);
    p.catch(() => this.sessions.delete(file));
    while (this.sessions.size > 5) {
      const oldest = this.sessions.keys().next().value;
      const old2 = this.sessions.get(oldest);
      this.sessions.delete(oldest);
      old2.then((x) => x.release()).catch(() => {
      });
    }
    return p;
  }
  async load(file, gpu) {
    const path = join(this.modelsDir, file);
    if (!existsSync(path)) throw new Error(`\u7F3A\u5C11\u6A21\u578B\u6587\u4EF6\uFF1A${file}`);
    if (gpu && this.gpuOk !== false) {
      try {
        const s = await ort.InferenceSession.create(path, { executionProviders: ["dml", "cpu"], logSeverityLevel: 3 });
        this.gpuOk = true;
        return s;
      } catch {
        this.gpuOk = false;
      }
    }
    return ort.InferenceSession.create(path, { executionProviders: ["cpu"], logSeverityLevel: 3 });
  }
  // Start loading a model in the background so the first real use is fast.
  warmup(kind) {
    const p = kind === "lama" ? this.session("lama.onnx", false) : kind === "ocr" ? this.session(OCR_DET, false) : this.session(MATTING[kind].file, MATTING[kind].gpu);
    p.catch(() => {
    });
  }
  async decode(input) {
    const key = createHash("sha1").update(input).digest("hex");
    if (this.decoded?.key === key) return this.decoded;
    const r2 = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    this.decoded = { key, W: r2.info.width, H: r2.info.height, rgba: r2.data };
    return this.decoded;
  }
  // Full-resolution alpha matte (W*H bytes), cached for the last two image/model pairs.
  matte(src, model) {
    const k = `${src.key}:${model}`;
    const hit = this.mattes.get(k);
    if (hit) return hit;
    const p = this.computeMatte(src, model);
    this.mattes.set(k, p);
    p.catch(() => this.mattes.delete(k));
    while (this.mattes.size > 2) this.mattes.delete(this.mattes.keys().next().value);
    return p;
  }
  async computeMatte(src, model) {
    const cfg = MATTING[model];
    const S = cfg.size;
    const { W, H } = src;
    const small = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } }).removeAlpha().resize(S, S, { fit: "fill", kernel: "lanczos3" }).raw().toBuffer();
    let max = 1;
    for (let i = 0; i < small.length; i++) if (small[i] > max) max = small[i];
    const plane = S * S;
    const tensor = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) {
        tensor[c * plane + i] = (small[i * 3 + c] / max - IMAGENET_MEAN[c]) / cfg.std[c];
      }
    }
    const sess = await this.session(cfg.file, cfg.gpu);
    const out2 = await sess.run({ [sess.inputNames[0]]: new ort.Tensor("float32", tensor, [1, 3, S, S]) });
    const pred = out2[sess.outputNames[0]].data;
    let lo = Infinity;
    let hi = -Infinity;
    const p = new Float32Array(plane);
    for (let i = 0; i < plane; i++) {
      const v = cfg.sigmoid ? 1 / (1 + Math.exp(-pred[i])) : pred[i];
      p[i] = v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const range = hi - lo || 1;
    const mask8 = Buffer.alloc(plane);
    for (let i = 0; i < plane; i++) mask8[i] = Math.round((p[i] - lo) / range * 255);
    const mask = await sharp(mask8, { raw: { width: S, height: S, channels: 1 } }).resize(W, H, { fit: "fill", kernel: "lanczos3" }).extractChannel(0).raw().toBuffer();
    for (let i = 0; i < W * H; i++) mask[i] = Math.round(mask[i] * src.rgba[i * 4 + 3] / 255);
    return mask;
  }
  async compose(src, alpha, background, level = 6) {
    const { W, H } = src;
    const rgba = Buffer.from(src.rgba);
    for (let i = 0; i < W * H; i++) rgba[i * 4 + 3] = alpha[i];
    let img2 = sharp(rgba, { raw: { width: W, height: H, channels: 4 } });
    if (background) img2 = sharp(await img2.flatten({ background }).png({ compressionLevel: 1 }).toBuffer());
    return img2.png({ compressionLevel: level }).toBuffer();
  }
  async removeBackground(input, opts) {
    const src = await this.decode(input);
    const mask = await this.matte(src, opts.model);
    if (this.info().models.sam) this.samEmbed(src).catch(() => {
    });
    return this.compose(src, mask, opts.background);
  }
  samEmbed(src) {
    if (this.samEmb?.key === src.key) return this.samEmb.p;
    const p = (async () => {
      const { W, H } = src;
      const raw = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } }).removeAlpha().resize(SAM_SIZE, SAM_SIZE, { fit: "fill" }).raw().toBuffer();
      const plane = SAM_SIZE * SAM_SIZE;
      const t2 = new Float32Array(3 * plane);
      for (let i = 0; i < plane; i++) {
        for (let c = 0; c < 3; c++) t2[c * plane + i] = (raw[i * 3 + c] / 255 - IMAGENET_MEAN[c]) / IMAGENET_STD[c];
      }
      const sess = await this.session(SAM_ENCODER, true);
      return sess.run({ pixel_values: new ort.Tensor("float32", t2, [1, 3, SAM_SIZE, SAM_SIZE]) });
    })();
    this.samEmb = { key: src.key, p };
    this.samMasks.clear();
    p.catch(() => {
      if (this.samEmb?.p === p) this.samEmb = null;
    });
    return p;
  }
  // SAM logits (256x256) for the object under one click, or null when SAM finds no object there.
  async samMask(src, x, y) {
    const k = `${src.key}:${Math.round(x)},${Math.round(y)}`;
    if (this.samMasks.has(k)) return this.samMasks.get(k);
    const emb = await this.samEmbed(src);
    const sess = await this.session(SAM_DECODER, false);
    const r2 = await sess.run({
      input_points: new ort.Tensor("float32", Float32Array.from([x / src.W * SAM_SIZE, y / src.H * SAM_SIZE]), [1, 1, 1, 2]),
      input_labels: new ort.Tensor("int64", BigInt64Array.from([1n]), [1, 1, 1]),
      input_boxes: new ort.Tensor("float32", new Float32Array(0), [1, 0, 4]),
      "image_embeddings.0": emb["image_embeddings.0"],
      "image_embeddings.1": emb["image_embeddings.1"],
      "image_embeddings.2": emb["image_embeddings.2"]
    });
    const iou2 = r2.iou_scores.data;
    const objectScore = r2.object_score_logits.data[0];
    let best = 0;
    for (let i = 1; i < iou2.length; i++) if (iou2[i] > iou2[best]) best = i;
    const n = SAM_MASK * SAM_MASK;
    const all = r2.pred_masks.data;
    const m = objectScore > 0 ? all.slice(best * n, best * n + n) : null;
    this.samMasks.set(k, m);
    return m;
  }
  // Cutout with corrections: each click selects the object under it with SAM, then adds it to
  // (keep) or removes it from (remove) the automatic matte, in click order. The matte keeps its
  // fine edges everywhere the clicks don't touch.
  async refineCutout(input, opts, ops) {
    const src = await this.decode(input);
    const needSam = ops.some((o) => o.kind !== "stroke");
    const [matte] = await Promise.all([this.matte(src, opts.model), needSam ? this.samEmbed(src) : null]);
    const { W, H } = src;
    const alpha = Uint8Array.from(matte);
    for (const op of ops) {
      if (op.kind === "stroke") {
        applyStroke(alpha, W, H, op);
        continue;
      }
      const logits = await this.samMask(src, op.x, op.y);
      if (logits) applySamMask(alpha, W, H, logits, op.keep);
    }
    return this.compose(src, alpha, opts.background, 1);
  }
  // Faces in the image, biggest first. YuNet takes a 640 × 640 BGR image (0–255), letterboxed.
  async faces(src) {
    const { W, H } = src;
    const k = Math.max(W, H) / YUNET_SIZE;
    const w = Math.max(1, Math.round(W / k));
    const h = Math.max(1, Math.round(H / k));
    const raw = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } }).flatten({ background: "#000000" }).resize(w, h, { fit: "fill" }).extend({ right: YUNET_SIZE - w, bottom: YUNET_SIZE - h, background: "#000000" }).raw().toBuffer();
    const plane = YUNET_SIZE * YUNET_SIZE;
    const t2 = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) t2[c * plane + i] = raw[i * 3 + (2 - c)];
    const sess = await this.session(FACE_DET, false);
    const out2 = await sess.run({ [sess.inputNames[0]]: new ort.Tensor("float32", t2, [1, 3, YUNET_SIZE, YUNET_SIZE]) });
    const planes = {};
    for (const n of sess.outputNames) planes[n] = out2[n].data;
    return decodeYunet(planes, k).sort((a2, b2) => b2.w * b2.h - a2.w * a2.h);
  }
  // ID photo, first step: the person cut out with the head levelled, plus where the face is.
  async idPhotoPrepare(input) {
    const src = await this.decode(input);
    const { W, H } = src;
    const found = await this.faces(src);
    if (found.length === 0) throw new Error("\u6CA1\u6709\u627E\u5230\u4EBA\u8138\uFF0C\u8BF7\u6362\u4E00\u5F20\u6B63\u9762\u3001\u8138\u90E8\u6E05\u6670\u7684\u7167\u7247");
    const f = found[0];
    if (f.w < 60) throw new Error("\u4EBA\u8138\u592A\u5C0F\uFF0C\u8BF7\u6362\u4E00\u5F20\u4EBA\u50CF\u66F4\u5927\u3001\u66F4\u6E05\u6670\u7684\u7167\u7247");
    const tilt = Math.atan2(f.eyeR[1] - f.eyeL[1], f.eyeR[0] - f.eyeL[0]) * 180 / Math.PI;
    const rot = Math.abs(tilt) > 0.3 && Math.abs(tilt) < 20 ? -tilt : 0;
    const cx = (f.eyeL[0] + f.eyeR[0]) / 2;
    const x0 = Math.floor(cx - f.w * 2.6);
    const x1 = Math.ceil(cx + f.w * 2.6);
    const y0 = Math.floor(f.y - f.h * 1.6);
    const y1 = Math.ceil(f.y + f.h * 4.2);
    const rw = x1 - x0;
    const rh = y1 - y0;
    const cl = Math.max(0, x0);
    const ct = Math.max(0, y0);
    const cw = Math.min(W, x1) - cl;
    const ch = Math.min(H, y1) - ct;
    const scale = Math.min(1, 1600 / Math.max(rw, rh));
    const crop = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } }).extract({ left: cl, top: ct, width: cw, height: ch }).extend({ left: cl - x0, top: ct - y0, right: x1 - (cl + cw), bottom: y1 - (ct + ch), extendWith: "copy" }).raw().toBuffer();
    const rotated = await sharp(crop, { raw: { width: rw, height: rh, channels: 4 } }).rotate(rot, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).raw().toBuffer({ resolveWithObject: true });
    const tw = Math.max(1, Math.round(rotated.info.width * scale));
    const th = Math.max(1, Math.round(rotated.info.height * scale));
    const rgba = await sharp(rotated.data, { raw: { width: rotated.info.width, height: rotated.info.height, channels: 4 } }).resize(tw, th, { fit: "fill", kernel: "lanczos3" }).raw().toBuffer();
    const c = [rw / 2, rh / 2];
    const d = [rotated.info.width / 2, rotated.info.height / 2];
    const map = (p) => {
      const q = rotPt([p[0] - x0, p[1] - y0], rot, c, d);
      return [q[0] * scale, q[1] * scale];
    };
    const centre = map([f.x + f.w / 2, f.y + f.h / 2]);
    const face = {
      x: centre[0] - f.w * scale / 2,
      y: centre[1] - f.h * scale / 2,
      w: f.w * scale,
      h: f.h * scale,
      score: f.score,
      eyeL: map(f.eyeL),
      eyeR: map(f.eyeR),
      nose: map(f.nose),
      mouthL: map(f.mouthL),
      mouthR: map(f.mouthR)
    };
    const region = { key: `${src.key}:id`, W: tw, H: th, rgba };
    const model = existsSync(join(this.modelsDir, MATTING.birefnet.file)) ? "birefnet" : "human";
    const alpha = await this.matte(region, model);
    for (let i = 0; i < tw * th; i++) rgba[i * 4 + 3] = alpha[i];
    decontaminate(rgba, tw, th, tw / 1200);
    const chin = face.y + face.h;
    const crown = crownY(alpha, tw, th, face, chin);
    const png = await sharp(rgba, { raw: { width: tw, height: th, channels: 4 } }).png({ compressionLevel: 3 }).toBuffer();
    return {
      png,
      width: tw,
      height: th,
      face,
      crown: crown.y,
      crownGuessed: crown.guessed,
      chin,
      angle: rot,
      shortBottom: H - (f.y + f.h) < f.h * 0.6,
      faces: found.length
    };
  }
  // Face boxes (for "auto-select faces" when adding a mosaic), largest first, in image pixels.
  async detectFaces(input) {
    const found = await this.faces(await this.decode(input));
    return found.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }));
  }
  /**
   * Rebuild a pixelated (mosaic) area. Finds the block grid and takes one colour per block, grows
   * that tiny picture back smoothly, then lets a face-restoration model redraw any face in it.
   * This makes a believable picture, not the original one: what was inside each block is gone.
   * maskPng (optional): where the mosaic is; without it the mosaic is found automatically.
   */
  async demosaic(input, maskPng, onProgress) {
    const src = await this.decode(input);
    const { W, H } = src;
    let user = null;
    if (maskPng) {
      const a2 = await sharp(maskPng).ensureAlpha().extractChannel(3).resize(W, H, { fit: "fill" }).raw().toBuffer();
      user = new Uint8Array(W * H);
      let any = 0;
      for (let i = 0; i < W * H; i++) if (a2[i] > 127) user[i] = 1, any++;
      if (!any) user = null;
    }
    const m = findMosaic(src.rgba, W, H, user);
    if (!m) throw new Error(user ? "\u5708\u51FA\u7684\u5730\u65B9\u6CA1\u8BA4\u51FA\u9A6C\u8D5B\u514B\u65B9\u5757\uFF0C\u53EF\u4EE5\u6539\u7528\u201C\u76F4\u63A5\u62B9\u6389\u201D" : "\u6CA1\u6709\u627E\u5230\u9A6C\u8D5B\u514B\uFF0C\u8BF7\u7528\u753B\u7B14\u5708\u51FA\u6253\u7801\u7684\u5730\u65B9\u518D\u8BD5");
    onProgress?.(10);
    const g = sampleGrid(src.rgba, W, H, m);
    const tw = g.gw * m.s;
    const th = g.gh * m.s;
    const patch = await sharp(g.rgb, { raw: { width: g.gw, height: g.gh, channels: 3 } }).resize(tw, th, { fit: "fill", kernel: "cubic" }).raw().toBuffer();
    const out2 = Buffer.from(src.rgba);
    const weight = blendBack(out2, W, H, m, patch, tw, th, g.ox, g.oy);
    onProgress?.(30);
    const restored = this.faceRestoreModel() ? await this.restoreFaces(`${src.key}:demosaic`, out2, W, H, weight, 1, (p) => onProgress?.(30 + p * 0.7)) : 0;
    const png = await sharp(out2, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
    return { png, block: m.s, faces: restored };
  }
  /**
   * Redraw every face in `rgba` with the face model (in place). `limit` keeps faces whose centre
   * is outside it untouched and fades the change at its edge; `strength` 0…1 mixes in the
   * original. Returns how many faces were redrawn.
   */
  async restoreFaces(key, rgba, W, H, limit, strength, onProgress) {
    const model = this.faceRestoreModel();
    if (!model) throw new Error("\u7F3A\u5C11\u4EBA\u8138\u4FEE\u590D\u6A21\u578B\u6587\u4EF6");
    const found = (await this.faces({ key, W, H, rgba })).filter(
      (f) => f.w >= 16 && (!limit || limit[Math.round(f.y + f.h / 2) * W + Math.round(f.x + f.w / 2)] > 0.5)
    );
    const sess = await this.session(model, true);
    let done = 0;
    for (const f of found) {
      const mat = alignToTemplate([f.eyeL, f.eyeR, f.nose, f.mouthL, f.mouthR]);
      const t2 = warpFace(rgba, W, H, mat);
      const r2 = await sess.run({ input: new ort.Tensor("float32", t2, [1, 3, RESTORE_SIZE, RESTORE_SIZE]) });
      pasteFace(rgba, W, H, mat, r2[sess.outputNames[0]].data, limit, strength);
      done++;
      onProgress?.(100 * done / found.length);
    }
    return done;
  }
  /** Scratches and dust found on an old photo, as a mask PNG (painted pixels opaque). */
  async findScratches(input) {
    const src = await this.decode(input);
    const { W, H } = src;
    const r2 = Math.max(2, Math.round(Math.max(W, H) / 500));
    const gray2 = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } }).removeAlpha().greyscale().raw().toBuffer();
    const faces = await this.faces(src);
    const m = findScratches(gray2, W, H, r2, faces);
    const out2 = Buffer.alloc(W * H * 4);
    let count = 0;
    for (let i = 0; i < W * H; i++)
      if (m[i]) {
        out2[i * 4] = 255;
        out2[i * 4 + 1] = 61;
        out2[i * 4 + 2] = 113;
        out2[i * 4 + 3] = 255;
        count++;
      }
    return { png: await sharp(out2, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer(), count };
  }
  /**
   * Fill `mask` (1 = fill) with LaMa at full resolution, 512 px tiles at a time, so thin
   * scratches spread over a big photo stay sharp. Alters `rgba` in place.
   */
  async fillTiles(rgba, W, H, mask, onProgress) {
    const T = LAMA_SIZE;
    const step = T - 96;
    const tiles = [];
    for (let ty = 0; ty < H; ty += step) {
      for (let tx = 0; tx < W; tx += step) {
        const x0 = Math.max(0, Math.min(tx, W - T));
        const y0 = Math.max(0, Math.min(ty, H - T));
        let hit = false;
        for (let y = y0 + 48; y < Math.min(H, y0 + T - 48) && !hit; y++)
          for (let x = x0 + 48; x < Math.min(W, x0 + T - 48); x++) if (mask[y * W + x]) hit = true, x = W;
        if (!hit && (x0 === 0 || y0 === 0 || x0 + T >= W || y0 + T >= H)) {
          for (let y = y0; y < Math.min(H, y0 + T) && !hit; y++)
            for (let x = x0; x < Math.min(W, x0 + T); x++) if (mask[y * W + x]) hit = true, x = W;
        }
        if (hit) tiles.push([x0, y0]);
        if (tx + T >= W) break;
      }
      if (ty + T >= H) break;
    }
    const sess = await this.session("lama.onnx", false);
    const plane = T * T;
    let done = 0;
    for (const [x0, y0] of tiles) {
      const tw = Math.min(T, W);
      const th = Math.min(T, H);
      const imgT = new Float32Array(3 * plane);
      const maskT = new Float32Array(plane);
      for (let v = 0; v < T; v++) {
        for (let u = 0; u < T; u++) {
          const x = x0 + Math.min(u, tw - 1);
          const y = y0 + Math.min(v, th - 1);
          const i = y * W + x;
          const o = v * T + u;
          for (let c = 0; c < 3; c++) imgT[c * plane + o] = rgba[i * 4 + c] / 255;
          maskT[o] = mask[i];
        }
      }
      const out2 = await sess.run({
        image: new ort.Tensor("float32", imgT, [1, 3, T, T]),
        mask: new ort.Tensor("float32", maskT, [1, 1, T, T])
      });
      const res = out2[sess.outputNames[0]].data;
      const R = 6;
      const n = tw * th;
      const diff = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
      const cnt = new Float32Array(n);
      for (let v = 0; v < th; v++) {
        for (let u = 0; u < tw; u++) {
          const i = (y0 + v) * W + x0 + u;
          if (!mask[i]) continue;
          const acc = [0, 0, 0];
          let k = 0;
          for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const uu = u + du;
            const vv = v + dv;
            if (uu < 0 || vv < 0 || uu >= tw || vv >= th) continue;
            const j = (y0 + vv) * W + x0 + uu;
            if (mask[j]) continue;
            for (let c = 0; c < 3; c++) acc[c] += rgba[j * 4 + c];
            k++;
          }
          if (!k) continue;
          const o = v * T + u;
          for (let c = 0; c < 3; c++) diff[c][v * tw + u] = acc[c] / k - res[c * plane + o];
          cnt[v * tw + u] = 1;
        }
      }
      const blur = (a2) => {
        const t2 = new Float32Array(n);
        const b2 = new Float32Array(n);
        for (let v = 0; v < th; v++) {
          let s = 0;
          for (let u = -R; u < tw; u++) {
            if (u + R < tw) s += a2[v * tw + u + R];
            if (u - R - 1 >= 0) s -= a2[v * tw + u - R - 1];
            if (u >= 0) t2[v * tw + u] = s;
          }
        }
        for (let u = 0; u < tw; u++) {
          let s = 0;
          for (let v = -R; v < th; v++) {
            if (v + R < th) s += t2[(v + R) * tw + u];
            if (v - R - 1 >= 0) s -= t2[(v - R - 1) * tw + u];
            if (v >= 0) b2[v * tw + u] = s;
          }
        }
        return b2;
      };
      const cb = blur(cnt);
      const db = diff.map(blur);
      for (let v = 0; v < th; v++) {
        for (let u = 0; u < tw; u++) {
          const i = (y0 + v) * W + x0 + u;
          if (!mask[i]) continue;
          const o = v * T + u;
          const q = v * tw + u;
          for (let c = 0; c < 3; c++) {
            const fix = cb[q] > 0 ? db[c][q] / cb[q] : 0;
            rgba[i * 4 + c] = Math.max(0, Math.min(255, Math.round(res[c * plane + o] + fix)));
          }
        }
      }
      done++;
      onProgress?.(100 * done / tiles.length);
    }
  }
  /**
   * Repair an old photo: fill scratches (`maskPng`, painted = fill), fix faded colours, enlarge,
   * then redraw the faces. Each step is optional.
   */
  async restorePhoto(input, maskPng, opts, onProgress) {
    const src = await this.decode(input);
    let W = src.W;
    let H = src.H;
    let rgba = Buffer.from(src.rgba);
    const steps = [!!maskPng, opts.color, opts.scale > 1, opts.face].filter(Boolean).length || 1;
    let step = 0;
    const part = (p) => onProgress?.((step + p / 100) / steps * 100);
    if (maskPng) {
      const a2 = await sharp(maskPng).ensureAlpha().extractChannel(3).resize(W, H, { fit: "fill" }).raw().toBuffer();
      const m = new Uint8Array(W * H);
      let any = false;
      for (let i = 0; i < W * H; i++) if (a2[i] > 127) m[i] = 1, any = true;
      if (any) await this.fillTiles(rgba, W, H, m, part);
      step++;
    }
    if (opts.color) {
      autoColor(rgba, W, H);
      step++;
    }
    if (opts.scale > 1) {
      const png2 = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 1 }).toBuffer();
      const up = await sharp(await this.upscale(png2, { model: "photo", scale: opts.scale }, part)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      rgba = up.data;
      W = up.info.width;
      H = up.info.height;
      step++;
    }
    let faces = 0;
    if (opts.face) faces = await this.restoreFaces(`restore:${randomUUID()}`, rgba, W, H, null, opts.faceStrength, part);
    const png = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
    return { png, faces };
  }
  faceRestoreModel() {
    return existsSync(join(this.modelsDir, FACE_RESTORE)) ? FACE_RESTORE : null;
  }
  // Finds lines of text (titles, captions, watermarks). Boxes are in image pixels.
  async detectText(input) {
    const src = await this.decode(input);
    const { W, H } = src;
    const k = Math.min(1, 960 / Math.max(W, H));
    const w = Math.max(32, Math.round(W * k / 32) * 32);
    const h = Math.max(32, Math.round(H * k / 32) * 32);
    const raw = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } }).removeAlpha().resize(w, h, { fit: "fill" }).raw().toBuffer();
    const plane = w * h;
    const t2 = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) t2[c * plane + i] = (raw[i * 3 + (2 - c)] / 255 - IMAGENET_MEAN[c]) / IMAGENET_STD[c];
    }
    const sess = await this.session(OCR_DET, false);
    const out2 = await sess.run({ [sess.inputNames[0]]: new ort.Tensor("float32", t2, [1, 3, h, w]) });
    const prob = out2[sess.outputNames[0]].data;
    return textBoxes(prob, w, h, W / w, H / h, W, H);
  }
  // mask: PNG of the same size; painted pixels (alpha > 0) mark the area to remove.
  async inpaint(input, maskPng) {
    const orig = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const W = orig.info.width;
    const H = orig.info.height;
    const grow = Math.max(3, Math.round(Math.max(W, H) / 400));
    const mask = await sharp(maskPng).ensureAlpha().extractChannel(3).resize(W, H, { fit: "fill" }).blur(grow).threshold(8).extractChannel(0).raw().toBuffer();
    let x0 = W;
    let y0 = H;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (mask[y * W + x] > 127) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return input;
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    const side = Math.max(LAMA_SIZE, Math.round(Math.max(bw, bh) * 1.8));
    const cw = Math.min(W, side);
    const ch = Math.min(H, side);
    const cx = Math.min(Math.max(0, Math.round(x0 + bw / 2 - cw / 2)), W - cw);
    const cy = Math.min(Math.max(0, Math.round(y0 + bh / 2 - ch / 2)), H - ch);
    const rgbaImg = sharp(orig.data, { raw: { width: W, height: H, channels: 4 } });
    const crop = await rgbaImg.clone().extract({ left: cx, top: cy, width: cw, height: ch }).removeAlpha().resize(LAMA_SIZE, LAMA_SIZE, { fit: "fill", kernel: "lanczos3" }).raw().toBuffer();
    const cropMask = await sharp(mask, { raw: { width: W, height: H, channels: 1 } }).extract({ left: cx, top: cy, width: cw, height: ch }).resize(LAMA_SIZE, LAMA_SIZE, { fit: "fill" }).extractChannel(0).raw().toBuffer();
    const plane = LAMA_SIZE * LAMA_SIZE;
    const imgT = new Float32Array(3 * plane);
    const maskT = new Float32Array(plane);
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) imgT[c * plane + i] = crop[i * 3 + c] / 255;
      maskT[i] = cropMask[i] > 127 ? 1 : 0;
    }
    const sess = await this.session("lama.onnx", false);
    const out2 = await sess.run({
      image: new ort.Tensor("float32", imgT, [1, 3, LAMA_SIZE, LAMA_SIZE]),
      mask: new ort.Tensor("float32", maskT, [1, 1, LAMA_SIZE, LAMA_SIZE])
    });
    const res = out2[sess.outputNames[0]].data;
    const rgb = Buffer.alloc(plane * 3);
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) {
        rgb[i * 3 + c] = Math.max(0, Math.min(255, Math.round(res[c * plane + i])));
      }
    }
    const filled = await sharp(rgb, { raw: { width: LAMA_SIZE, height: LAMA_SIZE, channels: 3 } }).resize(cw, ch, { fit: "fill", kernel: "lanczos3" }).raw().toBuffer();
    const feather = await sharp(mask, { raw: { width: W, height: H, channels: 1 } }).extract({ left: cx, top: cy, width: cw, height: ch }).blur(Math.max(1, grow / 2)).extractChannel(0).raw().toBuffer();
    const outBuf = Buffer.from(orig.data);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const a2 = feather[y * cw + x] / 255;
        if (a2 <= 0) continue;
        const o = ((cy + y) * W + (cx + x)) * 4;
        const f = (y * cw + x) * 3;
        for (let c = 0; c < 3; c++) outBuf[o + c] = Math.round(outBuf[o + c] * (1 - a2) + filled[f + c] * a2);
      }
    }
    return sharp(outBuf, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
  }
  esrganExe() {
    return join(this.binDir, "realesrgan", "realesrgan-ncnn-vulkan.exe");
  }
  async upscale(input, opts, onProgress) {
    const exe = this.esrganExe();
    if (!existsSync(exe)) throw new Error("\u7F3A\u5C11 Real-ESRGAN \u7A0B\u5E8F");
    const dir = join(tmpdir(), "pixelforge");
    mkdirSync(dir, { recursive: true });
    const id = randomUUID();
    const inPath = join(dir, `${id}-in.png`);
    const outPath = join(dir, `${id}-out.png`);
    const meta2 = await sharp(input).metadata();
    const W = meta2.width;
    const H = meta2.height;
    const plan = upscalePlan(opts.model, opts.scale, W * H);
    const src = plan.halveInput ? sharp(input).resize(Math.round(W / 2), Math.round(H / 2), { kernel: "lanczos3" }) : sharp(input);
    writeFileSync(inPath, await src.png({ compressionLevel: 1 }).toBuffer());
    const { name, modelScale } = plan;
    try {
      await new Promise((resolve3, reject) => {
        const p = spawn(exe, ["-i", inPath, "-o", outPath, "-n", name, "-s", String(modelScale), "-f", "png", "-m", join(this.binDir, "realesrgan", "models")], {
          cwd: join(this.binDir, "realesrgan"),
          windowsHide: true
        });
        let log = "";
        const onData = (d) => {
          const s = d.toString();
          log += s;
          const m = s.match(/(\d+(?:\.\d+)?)%/g);
          if (m && onProgress) onProgress(parseFloat(m[m.length - 1]));
        };
        p.stderr.on("data", onData);
        p.stdout.on("data", onData);
        p.on("error", reject);
        p.on("close", (code) => {
          if (code === 0 && existsSync(outPath)) resolve3();
          else reject(new Error(`\u653E\u5927\u5931\u8D25\uFF08\u4EE3\u7801 ${code}\uFF09\uFF1A${log.slice(-300)}`));
        });
      });
      let out2 = readFileSync(outPath);
      const got = await sharp(out2).metadata();
      const tw = W * opts.scale;
      const th = H * opts.scale;
      if (got.width !== tw || got.height !== th) {
        out2 = await sharp(out2).resize(tw, th, { kernel: "lanczos3", fit: "fill" }).png({ compressionLevel: 6 }).toBuffer();
      }
      return out2;
    } finally {
      rmSync(inPath, { force: true });
      rmSync(outPath, { force: true });
    }
  }
};
var HALVE_ABOVE_PIXELS = 2e6;
function upscalePlan(model, scale, pixels) {
  if (model === "anime") {
    return scale === 2 ? { name: "realesr-animevideov3-x2", modelScale: 2, halveInput: false } : { name: "realesrgan-x4plus-anime", modelScale: 4, halveInput: false };
  }
  return { name: "realesrgan-x4plus", modelScale: 4, halveInput: scale === 2 && pixels > HALVE_ABOVE_PIXELS };
}
function applyStroke(alpha, W, H, s) {
  const r2 = Math.max(0.5, s.size / 2);
  const n = s.pts.length >> 1;
  if (n === 0) return;
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (let k = 0; k < n; k++) {
    bx0 = Math.min(bx0, s.pts[2 * k]);
    bx1 = Math.max(bx1, s.pts[2 * k]);
    by0 = Math.min(by0, s.pts[2 * k + 1]);
    by1 = Math.max(by1, s.pts[2 * k + 1]);
  }
  const X0 = Math.max(0, Math.floor(bx0 - r2 - 1));
  const Y0 = Math.max(0, Math.floor(by0 - r2 - 1));
  const X1 = Math.min(W - 1, Math.ceil(bx1 + r2 + 1));
  const Y1 = Math.min(H - 1, Math.ceil(by1 + r2 + 1));
  if (X1 < X0 || Y1 < Y0) return;
  const bw = X1 - X0 + 1;
  const cov = new Uint8Array(bw * (Y1 - Y0 + 1));
  for (let k = 0; k < Math.max(1, n - 1); k++) {
    const ax = s.pts[2 * k];
    const ay = s.pts[2 * k + 1];
    const ex2 = n > 1 ? s.pts[2 * k + 2] : ax;
    const ey2 = n > 1 ? s.pts[2 * k + 3] : ay;
    const dx = ex2 - ax;
    const dy = ey2 - ay;
    const len2 = dx * dx + dy * dy;
    const x0 = Math.max(X0, Math.floor(Math.min(ax, ex2) - r2 - 1));
    const x1 = Math.min(X1, Math.ceil(Math.max(ax, ex2) + r2 + 1));
    const y0 = Math.max(Y0, Math.floor(Math.min(ay, ey2) - r2 - 1));
    const y1 = Math.min(Y1, Math.ceil(Math.max(ay, ey2) + r2 + 1));
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      const row = (y - Y0) * bw - X0;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        let t2 = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
        t2 = t2 < 0 ? 0 : t2 > 1 ? 1 : t2;
        const qx = px - (ax + t2 * dx);
        const qy = py - (ay + t2 * dy);
        const c = r2 + 0.5 - Math.sqrt(qx * qx + qy * qy);
        if (c <= 0) continue;
        const v = c >= 1 ? 255 : Math.round(c * 255);
        if (v > cov[row + x]) cov[row + x] = v;
      }
    }
  }
  for (let y = Y0; y <= Y1; y++) {
    const row = (y - Y0) * bw;
    for (let x = X0; x <= X1; x++) {
      const v = cov[row + x - X0];
      if (!v) continue;
      const i = y * W + x;
      alpha[i] = s.keep ? Math.max(alpha[i], v) : Math.min(alpha[i], 255 - v);
    }
  }
}
function applySamMask(alpha, W, H, logits, keep) {
  const M = SAM_MASK;
  let c0 = M;
  let r0 = M;
  let c1 = -1;
  let r1 = -1;
  for (let r2 = 0; r2 < M; r2++) {
    for (let c = 0; c < M; c++) {
      if (logits[r2 * M + c] > -4) {
        if (c < c0) c0 = c;
        if (c > c1) c1 = c;
        if (r2 < r0) r0 = r2;
        if (r2 > r1) r1 = r2;
      }
    }
  }
  if (c1 < 0) return;
  const x0 = Math.max(0, Math.floor((c0 - 1) * W / M));
  const x1 = Math.min(W, Math.ceil((c1 + 2) * W / M));
  const y0 = Math.max(0, Math.floor((r0 - 1) * H / M));
  const y1 = Math.min(H, Math.ceil((r1 + 2) * H / M));
  const sx = M / W;
  const sy = M / H;
  for (let y = y0; y < y1; y++) {
    const v = Math.min(M - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const ra = Math.floor(v);
    const rb = Math.min(M - 1, ra + 1);
    const fy = v - ra;
    for (let x = x0; x < x1; x++) {
      const u = Math.min(M - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const ca = Math.floor(u);
      const cb = Math.min(M - 1, ca + 1);
      const fx = u - ca;
      const l = (logits[ra * M + ca] * (1 - fx) + logits[ra * M + cb] * fx) * (1 - fy) + (logits[rb * M + ca] * (1 - fx) + logits[rb * M + cb] * fx) * fy;
      const s = l <= -0.5 ? 0 : l >= 0.5 ? 255 : Math.round((l + 0.5) * 255);
      const i = y * W + x;
      if (keep) {
        if (s > alpha[i]) alpha[i] = s;
      } else if (255 - s < alpha[i]) alpha[i] = 255 - s;
    }
  }
}
function textBoxes(prob, w, h, sx, sy, W, H) {
  const seen = new Uint8Array(w * h);
  const stack = [];
  const boxes = [];
  const visit = (j) => {
    if (!seen[j] && prob[j] > 0.3) {
      seen[j] = 1;
      stack.push(j);
    }
  };
  for (let i = 0; i < w * h; i++) {
    if (prob[i] <= 0.3 || seen[i]) continue;
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    let sum = 0;
    let cnt = 0;
    seen[i] = 1;
    stack.push(i);
    while (stack.length) {
      const j = stack.pop();
      const x = j % w;
      const y = (j - x) / w;
      sum += prob[j];
      cnt++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0) visit(j - 1);
      if (x < w - 1) visit(j + 1);
      if (y > 0) visit(j - w);
      if (y < h - 1) visit(j + w);
    }
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (Math.min(bw, bh) < 3 || sum / cnt < 0.6) continue;
    const d = bw * bh * 1.5 / (2 * (bw + bh));
    const bx0 = Math.max(0, Math.round((x0 - d) * sx));
    const by0 = Math.max(0, Math.round((y0 - d) * sy));
    const bx1 = Math.min(W, Math.round((x1 + 1 + d) * sx));
    const by1 = Math.min(H, Math.round((y1 + 1 + d) * sy));
    boxes.push({ x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0, score: Math.round(sum / cnt * 100) / 100 });
  }
  return boxes;
}

// scripts/restore-test.ts
var [img, out, real] = process.argv.slice(2);
mkdirSync2(out, { recursive: true });
var eng = new Engine(resolve2("resources/models"), resolve2("resources/bin"));
async function age(file) {
  const base = sharp2(file).resize(700, 900, { fit: "inside" });
  const { data, info } = await base.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  let seed = 7;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < W * H; i++) {
    const g = data[i * 3] * 0.3 + data[i * 3 + 1] * 0.59 + data[i * 3 + 2] * 0.11;
    const f = 70 + g * 0.6 + (rnd() - 0.5) * 22;
    data[i * 3] = Math.min(255, f * 1.08 + 12);
    data[i * 3 + 1] = Math.min(255, f * 0.95 + 8);
    data[i * 3 + 2] = Math.min(255, f * 0.72);
  }
  let paths = "";
  for (let k = 0; k < 9; k++) {
    let x = rnd() * W;
    let y = rnd() * H;
    let d = `M${x.toFixed(1)},${y.toFixed(1)}`;
    for (let s = 0; s < 6; s++) {
      x += (rnd() - 0.5) * 160;
      y += (rnd() - 0.3) * 160;
      d += ` L${x.toFixed(1)},${y.toFixed(1)}`;
    }
    paths += `<path d="${d}" stroke="rgb(245,240,225)" stroke-width="${(1 + rnd() * 2).toFixed(1)}" fill="none" opacity="0.9"/>`;
  }
  for (let k = 0; k < 40; k++) paths += `<circle cx="${(rnd() * W).toFixed(0)}" cy="${(rnd() * H).toFixed(0)}" r="${(1 + rnd() * 2.5).toFixed(1)}" fill="${rnd() > 0.5 ? "#f4efe0" : "#2a2418"}"/>`;
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${paths}</svg>`);
  return sharp2(data, { raw: { width: W, height: H, channels: 3 } }).composite([{ input: svg }]).jpeg({ quality: 80 }).toBuffer();
}
var old = real ? readFileSync2(real) : await age(img);
var oldPng = await sharp2(old).png().toBuffer();
writeFileSync2(join2(out, "old.png"), oldPng);
var t = Date.now();
var sc = await eng.findScratches(oldPng);
console.log(`scratches: ${sc.count} px, ${Date.now() - t} ms`);
writeFileSync2(join2(out, "mask.png"), sc.png);
t = Date.now();
var r = await eng.restorePhoto(oldPng, sc.png, { color: true, face: true, faceStrength: 0.8, scale: 2 }, (p) => process.stdout.write(`\r${p.toFixed(0)}%  `));
console.log(`
restore: faces ${r.faces}, ${Date.now() - t} ms`);
writeFileSync2(join2(out, "fixed.png"), r.png);
var meta = await sharp2(oldPng).metadata();
var a = await sharp2(oldPng).resize(meta.width * 2, meta.height * 2, { kernel: "nearest" }).composite([{ input: await sharp2(sc.png).resize(meta.width * 2, meta.height * 2, { kernel: "nearest" }).ensureAlpha(0.6).png().toBuffer(), blend: "over" }]).png().toBuffer();
var b = await sharp2(oldPng).resize(meta.width * 2, meta.height * 2).png().toBuffer();
await sharp2({ create: { width: meta.width * 6, height: meta.height * 2, channels: 3, background: "#fff" } }).composite([
  { input: b, left: 0, top: 0 },
  { input: a, left: meta.width * 2, top: 0 },
  { input: r.png, left: meta.width * 4, top: 0 }
]).png().toBuffer().then((b2) => sharp2(b2).resize(1500).toFile(join2(out, "cmp.png")));
