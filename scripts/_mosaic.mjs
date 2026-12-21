// scripts/mosaic-test.ts
import sharp2 from "sharp";
import { writeFileSync as writeFileSync2, mkdirSync as mkdirSync2 } from "node:fs";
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
function periodicRuns(g, W2, H, vertical, inside, mark, lens, starts) {
  const lines = vertical ? W2 : H;
  const len = vertical ? H : W2;
  const at = (line, k) => vertical ? k * W2 + line : line * W2 + k;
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
    for (let r = 2; r < runs.length - 2; r += 2) {
      const n = runs[r + 1];
      if (n < MIN_RUN || n > MAX_RUN) continue;
      const prev = runs[r - 1];
      const next = runs[r + 3];
      if (Math.abs(prev - n) > 1 && Math.abs(next - n) > 1) continue;
      const st = runs[r];
      if (inside && !inside[at(l, st + (n >> 1))]) continue;
      for (let k = st; k < st + n; k++) mark[at(l, k)] = 1;
      lens[n] += 1;
      let h = starts.get(n);
      if (!h) starts.set(n, h = new Float64Array(n));
      h[st % n] += 1;
    }
  }
}
function boxMean(src, w, h, r) {
  if (r < 1) return src.slice();
  const tmp = new Float32Array(w * h);
  const out2 = new Float32Array(w * h);
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / n;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out2[y * w + x] = acc / n;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out2;
}
function snapToCells(g, W2, H, s, px, py, rough) {
  const ox = px - s;
  const oy = py - s;
  const cw = Math.ceil((W2 - ox) / s);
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
        for (let x = Math.max(0, ox + i * s + inset); x < Math.min(W2, ox + (i + 1) * s - inset); x++) {
          const v = g[y * W2 + x];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
          inside += rough[y * W2 + x];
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
  const out2 = new Uint8Array(W2 * H);
  for (let y = 0; y < H; y++) {
    const j = Math.floor((y - oy) / s);
    for (let x = 0; x < W2; x++) if (on[j * cw + Math.floor((x - ox) / s)]) out2[y * W2 + x] = 1;
  }
  return out2;
}
function findMosaic(rgba, W2, H, userMask) {
  const n = W2 * H;
  const g = gray(rgba, n);
  const hm = new Uint8Array(n);
  const vm = new Uint8Array(n);
  const lens = new Float64Array(MAX_RUN + 1);
  const hStarts = /* @__PURE__ */ new Map();
  const vStarts = /* @__PURE__ */ new Map();
  periodicRuns(g, W2, H, false, userMask, hm, lens, hStarts);
  periodicRuns(g, W2, H, true, userMask, vm, lens, vStarts);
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
    const dens = boxMean(both, W2, H, s);
    region = new Uint8Array(n);
    let area = 0;
    for (let i = 0; i < n; i++) if (dens[i] > 0.25) region[i] = 1, area++;
    if (area < s * s * 6) return null;
    region = snapToCells(g, W2, H, s, px, py, region);
  }
  let x0 = W2;
  let y0 = H;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W2; x++)
      if (region[y * W2 + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < x0) return null;
  return { s, px, py, region, x0, y0, x1: x1 + 1, y1: y1 + 1 };
}
function sampleGrid(rgba, W2, H, m, pad = 2) {
  const { s } = m;
  const ox = m.px + Math.floor((m.x0 - m.px) / s) * s - pad * s;
  const oy = m.py + Math.floor((m.y0 - m.py) / s) * s - pad * s;
  const gw = Math.ceil((m.x1 - ox) / s) + pad;
  const gh = Math.ceil((m.y1 - oy) / s) + pad;
  const rgb = Buffer.alloc(gw * gh * 3);
  const a = Math.floor(s / 4);
  const b = Math.max(a + 1, Math.ceil(s * 3 / 4));
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      let r = 0;
      let gg = 0;
      let bb = 0;
      let c = 0;
      for (let y = oy + j * s + a; y < oy + j * s + b; y++) {
        const yy = Math.min(H - 1, Math.max(0, y));
        for (let x = ox + i * s + a; x < ox + i * s + b; x++) {
          const k = (yy * W2 + Math.min(W2 - 1, Math.max(0, x))) * 4;
          r += rgba[k];
          gg += rgba[k + 1];
          bb += rgba[k + 2];
          c++;
        }
      }
      const o = (j * gw + i) * 3;
      rgb[o] = r / c;
      rgb[o + 1] = gg / c;
      rgb[o + 2] = bb / c;
    }
  }
  return { rgb, gw, gh, ox, oy };
}
function blendBack(rgba, W2, H, m, patch, pw, ph, ox, oy) {
  const n = W2 * H;
  const f2 = new Float32Array(n);
  for (let i = 0; i < n; i++) f2[i] = m.region[i];
  const grow = boxMean(f2, W2, H, Math.max(1, Math.round(m.s / 2)));
  for (let i = 0; i < n; i++) f2[i] = grow[i] > 0.02 ? 1 : 0;
  const w = boxMean(f2, W2, H, Math.max(1, Math.round(m.s / 3)));
  for (let y = Math.max(0, oy); y < Math.min(H, oy + ph); y++) {
    for (let x = Math.max(0, ox); x < Math.min(W2, ox + pw); x++) {
      const i = y * W2 + x;
      const a = w[i];
      if (a <= 0) continue;
      const p = ((y - oy) * pw + (x - ox)) * 3;
      for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(rgba[i * 4 + c] * (1 - a) + patch[p + c] * a);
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
  const a = sxx / norm;
  const b = sxy / norm;
  return [a, -b, tx - (a * mx - b * my), b, a, ty - (b * mx + a * my)];
}
function invert(m) {
  const [a, b, tx, c, d, ty] = m;
  const det = a * d - b * c;
  const ia = d / det;
  const ib = -b / det;
  const ic = -c / det;
  const id = a / det;
  return [ia, ib, -(ia * tx + ib * ty), ic, id, -(ic * tx + id * ty)];
}
function sample(rgba, W2, H, x, y, out2) {
  x = Math.min(W2 - 1, Math.max(0, x));
  y = Math.min(H - 1, Math.max(0, y));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(W2 - 1, x0 + 1);
  const y1 = Math.min(H - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  for (let c = 0; c < 3; c++) {
    const p00 = rgba[(y0 * W2 + x0) * 4 + c];
    const p10 = rgba[(y0 * W2 + x1) * 4 + c];
    const p01 = rgba[(y1 * W2 + x0) * 4 + c];
    const p11 = rgba[(y1 * W2 + x1) * 4 + c];
    out2[c] = (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy;
  }
}
function warpFace(rgba, W2, H, m) {
  const S = RESTORE_SIZE;
  const inv = invert(m);
  const t = new Float32Array(3 * S * S);
  const px = [0, 0, 0];
  for (let v = 0; v < S; v++) {
    for (let u = 0; u < S; u++) {
      sample(rgba, W2, H, inv[0] * u + inv[1] * v + inv[2], inv[3] * u + inv[4] * v + inv[5], px);
      for (let c = 0; c < 3; c++) t[c * S * S + v * S + u] = px[c] / 127.5 - 1;
    }
  }
  return t;
}
function pasteFace(rgba, W2, H, m, face, limit) {
  const S = RESTORE_SIZE;
  const inv = invert(m);
  const corners = [
    [0, 0],
    [S, 0],
    [0, S],
    [S, S]
  ].map(([u, v]) => [inv[0] * u + inv[1] * v + inv[2], inv[3] * u + inv[4] * v + inv[5]]);
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p[0]))));
  const x1 = Math.min(W2, Math.ceil(Math.max(...corners.map((p) => p[0]))));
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
      const r = Math.sqrt(dx * dx + dy * dy);
      let a = r < 0.8 ? 1 : r > 1 ? 0 : (1 - r) / 0.2;
      if (limit) a *= limit[y * W2 + x];
      if (a <= 0) continue;
      const ux = Math.floor(u);
      const vy = Math.floor(v);
      const fx = u - ux;
      const fy = v - vy;
      const ux1 = Math.min(S - 1, ux + 1);
      const vy1 = Math.min(S - 1, vy + 1);
      const i = (y * W2 + x) * 4;
      for (let c = 0; c < 3; c++) {
        const o = c * plane;
        const val = (face[o + vy * S + ux] * (1 - fx) + face[o + vy * S + ux1] * fx) * (1 - fy) + (face[o + vy1 * S + ux] * (1 - fx) + face[o + vy1 * S + ux1] * fx) * fy;
        const p = Math.max(0, Math.min(255, (val + 1) * 127.5));
        rgba[i + c] = Math.round(rgba[i + c] * (1 - a) + p * a);
      }
    }
  }
}

// src/main/idphoto.ts
var YUNET_SIZE = 640;
var STRIDES = [8, 16, 32];
function decodeYunet(out2, k, minScore = 0.6) {
  const faces2 = [];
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
      const r = Math.floor(i / cols);
      const col = i % cols;
      const cx = (col + box[i * 4]) * s;
      const cy = (r + box[i * 4 + 1]) * s;
      const w = Math.exp(box[i * 4 + 2]) * s;
      const h = Math.exp(box[i * 4 + 3]) * s;
      const lm = [];
      for (let j = 0; j < 5; j++) lm.push([(kps[i * 10 + j * 2] + col) * s * k, (kps[i * 10 + j * 2 + 1] + r) * s * k]);
      const [e1, e2] = lm[0][0] < lm[1][0] ? [lm[0], lm[1]] : [lm[1], lm[0]];
      const [m1, m2] = lm[3][0] < lm[4][0] ? [lm[3], lm[4]] : [lm[4], lm[3]];
      faces2.push({ x: (cx - w / 2) * k, y: (cy - h / 2) * k, w: w * k, h: h * k, score, eyeL: e1, eyeR: e2, nose: lm[2], mouthL: m1, mouthR: m2 });
    }
  }
  faces2.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const f2 of faces2) {
    if (kept.every((g) => iou(f2, g) < 0.3)) kept.push(f2);
  }
  return kept;
}
function iou(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return i / (a.w * a.h + b.w * b.h - i);
}
function rotPt(p, deg, c, d) {
  const a = deg * Math.PI / 180;
  const x = p[0] - c[0];
  const y = p[1] - c[1];
  return [Math.cos(a) * x - Math.sin(a) * y + d[0], Math.sin(a) * x + Math.cos(a) * y + d[1]];
}
function boxBlur(src, w, h, r) {
  if (r < 1) return src.slice();
  const tmp = new Float32Array(w * h);
  const out2 = new Float32Array(w * h);
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / n;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out2[y * w + x] = acc / n;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out2;
}
function decontaminate(rgba, W2, H, scale) {
  const n = W2 * H;
  const A = new Float32Array(n);
  const I = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    A[i] = rgba[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) I[c][i] = rgba[i * 4 + c] / 255;
  }
  let F = I.map((p) => p.slice());
  let B = I.map((p) => p.slice());
  for (const r of [Math.max(4, Math.round(90 * scale)), Math.max(2, Math.round(6 * scale))]) {
    const bA = boxBlur(A, W2, H, r);
    const inv = new Float32Array(n);
    for (let i = 0; i < n; i++) inv[i] = 1 - A[i];
    const bInv = boxBlur(inv, W2, H, r);
    const nF = [];
    const nB = [];
    for (let c = 0; c < 3; c++) {
      const fa = new Float32Array(n);
      const bb = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        fa[i] = F[c][i] * A[i];
        bb[i] = B[c][i] * inv[i];
      }
      const bF = boxBlur(fa, W2, H, r);
      const bB = boxBlur(bb, W2, H, r);
      const f2 = new Float32Array(n);
      const b = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const fb = bF[i] / (bA[i] + 1e-5);
        const bg = bB[i] / (bInv[i] + 1e-5);
        const a = A[i];
        f2[i] = Math.min(1, Math.max(0, fb + a * (I[c][i] - a * fb - (1 - a) * bg)));
        b[i] = Math.min(1, Math.max(0, bg + (1 - a) * (I[c][i] - a * fb - (1 - a) * bg)));
      }
      nF.push(f2);
      nB.push(b);
    }
    F = nF;
    B = nB;
  }
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3];
    if (a === 0 || a === 255) continue;
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(F[c][i] * 255);
  }
}
function crownY(alpha, W2, H, face, chin) {
  const eyeY = (face.eyeL[1] + face.eyeR[1]) / 2;
  const ec = Math.max(1, chin - eyeY);
  const cx = face.x + face.w / 2;
  const a = Math.max(0, Math.round(cx - face.w * 0.3));
  const b = Math.min(W2 - 1, Math.round(cx + face.w * 0.3));
  const need = Math.max(2, (b - a + 1) * 0.25);
  const hi = Math.max(0, Math.round(eyeY - ec * 1.5));
  const lo = Math.round(eyeY - ec * 0.8);
  let y = Math.min(H - 1, Math.round(eyeY));
  for (; y > 0; y--) {
    let n = 0;
    for (let x = a; x <= b; x++) if (alpha[(y - 1) * W2 + x] > 128) n++;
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
    const has = (f2) => existsSync(join(this.modelsDir, f2));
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
      const old = this.sessions.get(oldest);
      this.sessions.delete(oldest);
      old.then((x) => x.release()).catch(() => {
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
  async decode(input2) {
    const key = createHash("sha1").update(input2).digest("hex");
    if (this.decoded?.key === key) return this.decoded;
    const r = await sharp(input2).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    this.decoded = { key, W: r.info.width, H: r.info.height, rgba: r.data };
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
    const { W: W2, H } = src;
    const small = await sharp(src.rgba, { raw: { width: W2, height: H, channels: 4 } }).removeAlpha().resize(S, S, { fit: "fill", kernel: "lanczos3" }).raw().toBuffer();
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
    const mask = await sharp(mask8, { raw: { width: S, height: S, channels: 1 } }).resize(W2, H, { fit: "fill", kernel: "lanczos3" }).extractChannel(0).raw().toBuffer();
    for (let i = 0; i < W2 * H; i++) mask[i] = Math.round(mask[i] * src.rgba[i * 4 + 3] / 255);
    return mask;
  }
  async compose(src, alpha, background, level = 6) {
    const { W: W2, H } = src;
    const rgba = Buffer.from(src.rgba);
    for (let i = 0; i < W2 * H; i++) rgba[i * 4 + 3] = alpha[i];
    let img2 = sharp(rgba, { raw: { width: W2, height: H, channels: 4 } });
    if (background) img2 = sharp(await img2.flatten({ background }).png({ compressionLevel: 1 }).toBuffer());
    return img2.png({ compressionLevel: level }).toBuffer();
  }
  async removeBackground(input2, opts) {
    const src = await this.decode(input2);
    const mask = await this.matte(src, opts.model);
    if (this.info().models.sam) this.samEmbed(src).catch(() => {
    });
    return this.compose(src, mask, opts.background);
  }
  samEmbed(src) {
    if (this.samEmb?.key === src.key) return this.samEmb.p;
    const p = (async () => {
      const { W: W2, H } = src;
      const raw = await sharp(src.rgba, { raw: { width: W2, height: H, channels: 4 } }).removeAlpha().resize(SAM_SIZE, SAM_SIZE, { fit: "fill" }).raw().toBuffer();
      const plane = SAM_SIZE * SAM_SIZE;
      const t = new Float32Array(3 * plane);
      for (let i = 0; i < plane; i++) {
        for (let c = 0; c < 3; c++) t[c * plane + i] = (raw[i * 3 + c] / 255 - IMAGENET_MEAN[c]) / IMAGENET_STD[c];
      }
      const sess = await this.session(SAM_ENCODER, true);
      return sess.run({ pixel_values: new ort.Tensor("float32", t, [1, 3, SAM_SIZE, SAM_SIZE]) });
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
    const r = await sess.run({
      input_points: new ort.Tensor("float32", Float32Array.from([x / src.W * SAM_SIZE, y / src.H * SAM_SIZE]), [1, 1, 1, 2]),
      input_labels: new ort.Tensor("int64", BigInt64Array.from([1n]), [1, 1, 1]),
      input_boxes: new ort.Tensor("float32", new Float32Array(0), [1, 0, 4]),
      "image_embeddings.0": emb["image_embeddings.0"],
      "image_embeddings.1": emb["image_embeddings.1"],
      "image_embeddings.2": emb["image_embeddings.2"]
    });
    const iou2 = r.iou_scores.data;
    const objectScore = r.object_score_logits.data[0];
    let best = 0;
    for (let i = 1; i < iou2.length; i++) if (iou2[i] > iou2[best]) best = i;
    const n = SAM_MASK * SAM_MASK;
    const all = r.pred_masks.data;
    const m = objectScore > 0 ? all.slice(best * n, best * n + n) : null;
    this.samMasks.set(k, m);
    return m;
  }
  // Cutout with corrections: each click selects the object under it with SAM, then adds it to
  // (keep) or removes it from (remove) the automatic matte, in click order. The matte keeps its
  // fine edges everywhere the clicks don't touch.
  async refineCutout(input2, opts, ops) {
    const src = await this.decode(input2);
    const needSam = ops.some((o) => o.kind !== "stroke");
    const [matte] = await Promise.all([this.matte(src, opts.model), needSam ? this.samEmbed(src) : null]);
    const { W: W2, H } = src;
    const alpha = Uint8Array.from(matte);
    for (const op of ops) {
      if (op.kind === "stroke") {
        applyStroke(alpha, W2, H, op);
        continue;
      }
      const logits = await this.samMask(src, op.x, op.y);
      if (logits) applySamMask(alpha, W2, H, logits, op.keep);
    }
    return this.compose(src, alpha, opts.background, 1);
  }
  // Faces in the image, biggest first. YuNet takes a 640 × 640 BGR image (0–255), letterboxed.
  async faces(src) {
    const { W: W2, H } = src;
    const k = Math.max(W2, H) / YUNET_SIZE;
    const w = Math.max(1, Math.round(W2 / k));
    const h = Math.max(1, Math.round(H / k));
    const raw = await sharp(src.rgba, { raw: { width: W2, height: H, channels: 4 } }).flatten({ background: "#000000" }).resize(w, h, { fit: "fill" }).extend({ right: YUNET_SIZE - w, bottom: YUNET_SIZE - h, background: "#000000" }).raw().toBuffer();
    const plane = YUNET_SIZE * YUNET_SIZE;
    const t = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) t[c * plane + i] = raw[i * 3 + (2 - c)];
    const sess = await this.session(FACE_DET, false);
    const out2 = await sess.run({ [sess.inputNames[0]]: new ort.Tensor("float32", t, [1, 3, YUNET_SIZE, YUNET_SIZE]) });
    const planes = {};
    for (const n of sess.outputNames) planes[n] = out2[n].data;
    return decodeYunet(planes, k).sort((a, b) => b.w * b.h - a.w * a.h);
  }
  // ID photo, first step: the person cut out with the head levelled, plus where the face is.
  async idPhotoPrepare(input2) {
    const src = await this.decode(input2);
    const { W: W2, H } = src;
    const found = await this.faces(src);
    if (found.length === 0) throw new Error("\u6CA1\u6709\u627E\u5230\u4EBA\u8138\uFF0C\u8BF7\u6362\u4E00\u5F20\u6B63\u9762\u3001\u8138\u90E8\u6E05\u6670\u7684\u7167\u7247");
    const f2 = found[0];
    if (f2.w < 60) throw new Error("\u4EBA\u8138\u592A\u5C0F\uFF0C\u8BF7\u6362\u4E00\u5F20\u4EBA\u50CF\u66F4\u5927\u3001\u66F4\u6E05\u6670\u7684\u7167\u7247");
    const tilt = Math.atan2(f2.eyeR[1] - f2.eyeL[1], f2.eyeR[0] - f2.eyeL[0]) * 180 / Math.PI;
    const rot = Math.abs(tilt) > 0.3 && Math.abs(tilt) < 20 ? -tilt : 0;
    const cx = (f2.eyeL[0] + f2.eyeR[0]) / 2;
    const x0 = Math.floor(cx - f2.w * 2.6);
    const x1 = Math.ceil(cx + f2.w * 2.6);
    const y0 = Math.floor(f2.y - f2.h * 1.6);
    const y1 = Math.ceil(f2.y + f2.h * 4.2);
    const rw = x1 - x0;
    const rh = y1 - y0;
    const cl = Math.max(0, x0);
    const ct = Math.max(0, y0);
    const cw = Math.min(W2, x1) - cl;
    const ch = Math.min(H, y1) - ct;
    const scale = Math.min(1, 1600 / Math.max(rw, rh));
    const crop = await sharp(src.rgba, { raw: { width: W2, height: H, channels: 4 } }).extract({ left: cl, top: ct, width: cw, height: ch }).extend({ left: cl - x0, top: ct - y0, right: x1 - (cl + cw), bottom: y1 - (ct + ch), extendWith: "copy" }).raw().toBuffer();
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
    const centre = map([f2.x + f2.w / 2, f2.y + f2.h / 2]);
    const face = {
      x: centre[0] - f2.w * scale / 2,
      y: centre[1] - f2.h * scale / 2,
      w: f2.w * scale,
      h: f2.h * scale,
      score: f2.score,
      eyeL: map(f2.eyeL),
      eyeR: map(f2.eyeR),
      nose: map(f2.nose),
      mouthL: map(f2.mouthL),
      mouthR: map(f2.mouthR)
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
      shortBottom: H - (f2.y + f2.h) < f2.h * 0.6,
      faces: found.length
    };
  }
  // Face boxes (for "auto-select faces" when adding a mosaic), largest first, in image pixels.
  async detectFaces(input2) {
    const found = await this.faces(await this.decode(input2));
    return found.map((f2) => ({ x: f2.x, y: f2.y, w: f2.w, h: f2.h }));
  }
  /**
   * Rebuild a pixelated (mosaic) area. Finds the block grid and takes one colour per block, grows
   * that tiny picture back smoothly, then lets a face-restoration model redraw any face in it.
   * This makes a believable picture, not the original one: what was inside each block is gone.
   * maskPng (optional): where the mosaic is; without it the mosaic is found automatically.
   */
  async demosaic(input2, maskPng, onProgress) {
    const src = await this.decode(input2);
    const { W: W2, H } = src;
    let user = null;
    if (maskPng) {
      const a = await sharp(maskPng).ensureAlpha().extractChannel(3).resize(W2, H, { fit: "fill" }).raw().toBuffer();
      user = new Uint8Array(W2 * H);
      let any = 0;
      for (let i = 0; i < W2 * H; i++) if (a[i] > 127) user[i] = 1, any++;
      if (!any) user = null;
    }
    const m = findMosaic(src.rgba, W2, H, user);
    if (!m) throw new Error(user ? "\u5708\u51FA\u7684\u5730\u65B9\u6CA1\u8BA4\u51FA\u9A6C\u8D5B\u514B\u65B9\u5757\uFF0C\u53EF\u4EE5\u6539\u7528\u201C\u76F4\u63A5\u62B9\u6389\u201D" : "\u6CA1\u6709\u627E\u5230\u9A6C\u8D5B\u514B\uFF0C\u8BF7\u7528\u753B\u7B14\u5708\u51FA\u6253\u7801\u7684\u5730\u65B9\u518D\u8BD5");
    onProgress?.(10);
    const g = sampleGrid(src.rgba, W2, H, m);
    const tw = g.gw * m.s;
    const th = g.gh * m.s;
    const patch = await sharp(g.rgb, { raw: { width: g.gw, height: g.gh, channels: 3 } }).resize(tw, th, { fit: "fill", kernel: "cubic" }).raw().toBuffer();
    const out2 = Buffer.from(src.rgba);
    const weight = blendBack(out2, W2, H, m, patch, tw, th, g.ox, g.oy);
    onProgress?.(30);
    let restored = 0;
    const model = this.faceRestoreModel();
    if (model) {
      const found = (await this.faces({ key: `${src.key}:demosaic`, W: W2, H, rgba: out2 })).filter((f2) => {
        const cx = f2.x + f2.w / 2;
        const cy = f2.y + f2.h / 2;
        return weight[Math.round(cy) * W2 + Math.round(cx)] > 0.5;
      });
      for (const f2 of found) {
        const mat = alignToTemplate([f2.eyeL, f2.eyeR, f2.nose, f2.mouthL, f2.mouthR]);
        const t = warpFace(out2, W2, H, mat);
        const sess = await this.session(model, true);
        const feeds = { input: new ort.Tensor("float32", t, [1, 3, RESTORE_SIZE, RESTORE_SIZE]) };
        const r = await sess.run(feeds);
        pasteFace(out2, W2, H, mat, r[sess.outputNames[0]].data, weight);
        restored++;
        onProgress?.(30 + 70 * restored / found.length);
      }
    }
    const png = await sharp(out2, { raw: { width: W2, height: H, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
    return { png, block: m.s, faces: restored };
  }
  faceRestoreModel() {
    return existsSync(join(this.modelsDir, FACE_RESTORE)) ? FACE_RESTORE : null;
  }
  // Finds lines of text (titles, captions, watermarks). Boxes are in image pixels.
  async detectText(input2) {
    const src = await this.decode(input2);
    const { W: W2, H } = src;
    const k = Math.min(1, 960 / Math.max(W2, H));
    const w = Math.max(32, Math.round(W2 * k / 32) * 32);
    const h = Math.max(32, Math.round(H * k / 32) * 32);
    const raw = await sharp(src.rgba, { raw: { width: W2, height: H, channels: 4 } }).removeAlpha().resize(w, h, { fit: "fill" }).raw().toBuffer();
    const plane = w * h;
    const t = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) t[c * plane + i] = (raw[i * 3 + (2 - c)] / 255 - IMAGENET_MEAN[c]) / IMAGENET_STD[c];
    }
    const sess = await this.session(OCR_DET, false);
    const out2 = await sess.run({ [sess.inputNames[0]]: new ort.Tensor("float32", t, [1, 3, h, w]) });
    const prob = out2[sess.outputNames[0]].data;
    return textBoxes(prob, w, h, W2 / w, H / h, W2, H);
  }
  // mask: PNG of the same size; painted pixels (alpha > 0) mark the area to remove.
  async inpaint(input2, maskPng) {
    const orig = await sharp(input2).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const W2 = orig.info.width;
    const H = orig.info.height;
    const grow = Math.max(3, Math.round(Math.max(W2, H) / 400));
    const mask = await sharp(maskPng).ensureAlpha().extractChannel(3).resize(W2, H, { fit: "fill" }).blur(grow).threshold(8).extractChannel(0).raw().toBuffer();
    let x0 = W2;
    let y0 = H;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W2; x++) {
        if (mask[y * W2 + x] > 127) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return input2;
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    const side = Math.max(LAMA_SIZE, Math.round(Math.max(bw, bh) * 1.8));
    const cw = Math.min(W2, side);
    const ch = Math.min(H, side);
    const cx = Math.min(Math.max(0, Math.round(x0 + bw / 2 - cw / 2)), W2 - cw);
    const cy = Math.min(Math.max(0, Math.round(y0 + bh / 2 - ch / 2)), H - ch);
    const rgbaImg = sharp(orig.data, { raw: { width: W2, height: H, channels: 4 } });
    const crop = await rgbaImg.clone().extract({ left: cx, top: cy, width: cw, height: ch }).removeAlpha().resize(LAMA_SIZE, LAMA_SIZE, { fit: "fill", kernel: "lanczos3" }).raw().toBuffer();
    const cropMask = await sharp(mask, { raw: { width: W2, height: H, channels: 1 } }).extract({ left: cx, top: cy, width: cw, height: ch }).resize(LAMA_SIZE, LAMA_SIZE, { fit: "fill" }).extractChannel(0).raw().toBuffer();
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
    const feather = await sharp(mask, { raw: { width: W2, height: H, channels: 1 } }).extract({ left: cx, top: cy, width: cw, height: ch }).blur(Math.max(1, grow / 2)).extractChannel(0).raw().toBuffer();
    const outBuf = Buffer.from(orig.data);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const a = feather[y * cw + x] / 255;
        if (a <= 0) continue;
        const o = ((cy + y) * W2 + (cx + x)) * 4;
        const f2 = (y * cw + x) * 3;
        for (let c = 0; c < 3; c++) outBuf[o + c] = Math.round(outBuf[o + c] * (1 - a) + filled[f2 + c] * a);
      }
    }
    return sharp(outBuf, { raw: { width: W2, height: H, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
  }
  esrganExe() {
    return join(this.binDir, "realesrgan", "realesrgan-ncnn-vulkan.exe");
  }
  async upscale(input2, opts, onProgress) {
    const exe = this.esrganExe();
    if (!existsSync(exe)) throw new Error("\u7F3A\u5C11 Real-ESRGAN \u7A0B\u5E8F");
    const dir = join(tmpdir(), "pixelforge");
    mkdirSync(dir, { recursive: true });
    const id = randomUUID();
    const inPath = join(dir, `${id}-in.png`);
    const outPath = join(dir, `${id}-out.png`);
    const meta = await sharp(input2).metadata();
    const W2 = meta.width;
    const H = meta.height;
    const plan = upscalePlan(opts.model, opts.scale, W2 * H);
    const src = plan.halveInput ? sharp(input2).resize(Math.round(W2 / 2), Math.round(H / 2), { kernel: "lanczos3" }) : sharp(input2);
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
      const tw = W2 * opts.scale;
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
function applyStroke(alpha, W2, H, s) {
  const r = Math.max(0.5, s.size / 2);
  const n = s.pts.length >> 1;
  if (n === 0) return;
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (let k = 0; k < n; k++) {
    bx0 = Math.min(bx0, s.pts[2 * k]);
    bx1 = Math.max(bx1, s.pts[2 * k]);
    by0 = Math.min(by0, s.pts[2 * k + 1]);
    by1 = Math.max(by1, s.pts[2 * k + 1]);
  }
  const X0 = Math.max(0, Math.floor(bx0 - r - 1));
  const Y0 = Math.max(0, Math.floor(by0 - r - 1));
  const X1 = Math.min(W2 - 1, Math.ceil(bx1 + r + 1));
  const Y1 = Math.min(H - 1, Math.ceil(by1 + r + 1));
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
    const x0 = Math.max(X0, Math.floor(Math.min(ax, ex2) - r - 1));
    const x1 = Math.min(X1, Math.ceil(Math.max(ax, ex2) + r + 1));
    const y0 = Math.max(Y0, Math.floor(Math.min(ay, ey2) - r - 1));
    const y1 = Math.min(Y1, Math.ceil(Math.max(ay, ey2) + r + 1));
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      const row = (y - Y0) * bw - X0;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = px - (ax + t * dx);
        const qy = py - (ay + t * dy);
        const c = r + 0.5 - Math.sqrt(qx * qx + qy * qy);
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
      const i = y * W2 + x;
      alpha[i] = s.keep ? Math.max(alpha[i], v) : Math.min(alpha[i], 255 - v);
    }
  }
}
function applySamMask(alpha, W2, H, logits, keep) {
  const M = SAM_MASK;
  let c0 = M;
  let r0 = M;
  let c1 = -1;
  let r1 = -1;
  for (let r = 0; r < M; r++) {
    for (let c = 0; c < M; c++) {
      if (logits[r * M + c] > -4) {
        if (c < c0) c0 = c;
        if (c > c1) c1 = c;
        if (r < r0) r0 = r;
        if (r > r1) r1 = r;
      }
    }
  }
  if (c1 < 0) return;
  const x0 = Math.max(0, Math.floor((c0 - 1) * W2 / M));
  const x1 = Math.min(W2, Math.ceil((c1 + 2) * W2 / M));
  const y0 = Math.max(0, Math.floor((r0 - 1) * H / M));
  const y1 = Math.min(H, Math.ceil((r1 + 2) * H / M));
  const sx = M / W2;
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
      const i = y * W2 + x;
      if (keep) {
        if (s > alpha[i]) alpha[i] = s;
      } else if (255 - s < alpha[i]) alpha[i] = 255 - s;
    }
  }
}
function textBoxes(prob, w, h, sx, sy, W2, H) {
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
    const bx1 = Math.min(W2, Math.round((x1 + 1 + d) * sx));
    const by1 = Math.min(H, Math.round((y1 + 1 + d) * sy));
    boxes.push({ x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0, score: Math.round(sum / cnt * 100) / 100 });
  }
  return boxes;
}

// scripts/mosaic-test.ts
var [img, out] = process.argv.slice(2);
mkdirSync2(out, { recursive: true });
var eng = new Engine(resolve2("resources/models"), resolve2("resources/bin"));
var input = await sharp2(img).resize(1200, 1200, { fit: "inside" }).png().toBuffer();
var faces = await eng.detectFaces(input);
console.log("faces", faces.length, faces[0]);
var f = faces[0];
var { data, info } = await sharp2(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
var W = info.width;
for (const s of [8, 16]) {
  const px = Buffer.from(data);
  const x0 = Math.floor(f.x / s) * s, y0 = Math.floor(f.y / s) * s;
  for (let by = y0; by < f.y + f.h; by += s)
    for (let bx = x0; bx < f.x + f.w; bx += s) {
      const acc = [0, 0, 0];
      let n = 0;
      for (let y = by; y < by + s; y++) for (let x = bx; x < bx + s; x++) {
        const k = (y * W + x) * 4;
        acc[0] += data[k];
        acc[1] += data[k + 1];
        acc[2] += data[k + 2];
        n++;
      }
      for (let y = by; y < by + s; y++) for (let x = bx; x < bx + s; x++) {
        const k = (y * W + x) * 4;
        px[k] = acc[0] / n;
        px[k + 1] = acc[1] / n;
        px[k + 2] = acc[2] / n;
      }
    }
  const mos = await sharp2(px, { raw: { width: W, height: info.height, channels: 4 } }).jpeg({ quality: 85 }).toBuffer();
  const mosPng = await sharp2(mos).png().toBuffer();
  writeFileSync2(join2(out, `mos${s}.png`), mosPng);
  const t = Date.now();
  const r = await eng.demosaic(mosPng, null);
  console.log(`s=${s}: block ${r.block}, faces ${r.faces}, ${Date.now() - t} ms`);
  writeFileSync2(join2(out, `fix${s}.png`), r.png);
  const crop = { left: Math.max(0, x0 - 40), top: Math.max(0, y0 - 40), width: Math.round(Math.min(W - x0 + 40, f.w + 120)), height: Math.round(Math.min(info.height - y0 + 40, f.h + 120)) };
  const tiles = await Promise.all([input, mosPng, r.png].map((b) => sharp2(b).extract(crop).png().toBuffer()));
  await sharp2({ create: { width: crop.width * 3, height: crop.height, channels: 3, background: "#fff" } }).composite(tiles.map((t2, i) => ({ input: t2, left: i * crop.width, top: 0 }))).png().toFile(join2(out, `cmp${s}.png`));
}
