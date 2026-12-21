// Face restoration helpers: line a face up with the 512×512 template the models were trained
// on, and paste the result back. The model runs in engine.ts.
import type { Pt } from './idphoto'

export const RESTORE_SIZE = 512

// Where eyes, nose tip and mouth corners sit in the template (FFHQ, 512 px).
const TEMPLATE: Pt[] = [
  [0.37691676, 0.46864664],
  [0.62285697, 0.46912813],
  [0.50123859, 0.61331904],
  [0.39308822, 0.725411],
  [0.61150205, 0.72490465]
].map(([x, y]) => [x * RESTORE_SIZE, y * RESTORE_SIZE])

/** 2×3 matrix [a, b, tx, c, d, ty]: x' = a·x + b·y + tx, y' = c·x + d·y + ty. */
export type Affine = [number, number, number, number, number, number]

/** Best rotation + scale + shift taking `src` points onto the template (least squares). */
export function alignToTemplate(src: Pt[]): Affine {
  const n = src.length
  let mx = 0
  let my = 0
  let tx = 0
  let ty = 0
  for (let i = 0; i < n; i++) {
    mx += src[i][0] / n
    my += src[i][1] / n
    tx += TEMPLATE[i][0] / n
    ty += TEMPLATE[i][1] / n
  }
  let sxx = 0
  let sxy = 0
  let norm = 0
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - mx
    const y = src[i][1] - my
    const u = TEMPLATE[i][0] - tx
    const v = TEMPLATE[i][1] - ty
    sxx += x * u + y * v
    sxy += x * v - y * u
    norm += x * x + y * y
  }
  const a = sxx / norm
  const b = sxy / norm
  // [a −b; b a] is scale·rotation.
  return [a, -b, tx - (a * mx - b * my), b, a, ty - (b * mx + a * my)]
}

export function invert(m: Affine): Affine {
  const [a, b, tx, c, d, ty] = m
  const det = a * d - b * c
  const ia = d / det
  const ib = -b / det
  const ic = -c / det
  const id = a / det
  return [ia, ib, -(ia * tx + ib * ty), ic, id, -(ic * tx + id * ty)]
}

/** Bilinear sample of an RGBA image (edges clamped). */
function sample(rgba: Buffer | Uint8Array, W: number, H: number, x: number, y: number, out: number[]): void {
  x = Math.min(W - 1, Math.max(0, x))
  y = Math.min(H - 1, Math.max(0, y))
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const x1 = Math.min(W - 1, x0 + 1)
  const y1 = Math.min(H - 1, y0 + 1)
  const fx = x - x0
  const fy = y - y0
  for (let c = 0; c < 3; c++) {
    const p00 = rgba[(y0 * W + x0) * 4 + c]
    const p10 = rgba[(y0 * W + x1) * 4 + c]
    const p01 = rgba[(y1 * W + x0) * 4 + c]
    const p11 = rgba[(y1 * W + x1) * 4 + c]
    out[c] = (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy
  }
}

/** Cut the face out as a 512×512 CHW tensor in −1…1, using `m` (image → template). */
export function warpFace(rgba: Buffer | Uint8Array, W: number, H: number, m: Affine): Float32Array {
  const S = RESTORE_SIZE
  const inv = invert(m)
  const t = new Float32Array(3 * S * S)
  const px = [0, 0, 0]
  for (let v = 0; v < S; v++) {
    for (let u = 0; u < S; u++) {
      sample(rgba, W, H, inv[0] * u + inv[1] * v + inv[2], inv[3] * u + inv[4] * v + inv[5], px)
      for (let c = 0; c < 3; c++) t[c * S * S + v * S + u] = px[c] / 127.5 - 1
    }
  }
  return t
}

/**
 * Paste the restored face (CHW, −1…1) back into `rgba` through `m`, with a soft-edged oval so no
 * seam shows. `limit` (optional, full image size) keeps the change inside the mosaic area;
 * `strength` (0…1) mixes in the original face.
 */
export function pasteFace(rgba: Buffer, W: number, H: number, m: Affine, face: Float32Array, limit: Float32Array | null, strength = 1): void {
  const S = RESTORE_SIZE
  const inv = invert(m)
  // Bounding box of the template square in the image.
  const corners: Pt[] = [
    [0, 0],
    [S, 0],
    [0, S],
    [S, S]
  ].map(([u, v]) => [inv[0] * u + inv[1] * v + inv[2], inv[3] * u + inv[4] * v + inv[5]])
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p[0]))))
  const x1 = Math.min(W, Math.ceil(Math.max(...corners.map((p) => p[0]))))
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p[1]))))
  const y1 = Math.min(H, Math.ceil(Math.max(...corners.map((p) => p[1]))))
  const plane = S * S
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const u = m[0] * x + m[1] * y + m[2]
      const v = m[3] * x + m[4] * y + m[5]
      if (u < 0 || v < 0 || u > S - 1 || v > S - 1) continue
      // Soft oval over the face, fading out well inside the square.
      const dx = (u - S / 2) / (S * 0.42)
      const dy = (v - S * 0.55) / (S * 0.47)
      const r = Math.sqrt(dx * dx + dy * dy)
      let a = (r < 0.8 ? 1 : r > 1 ? 0 : (1 - r) / 0.2) * strength
      if (limit) a *= limit[y * W + x]
      if (a <= 0) continue
      const ux = Math.floor(u)
      const vy = Math.floor(v)
      const fx = u - ux
      const fy = v - vy
      const ux1 = Math.min(S - 1, ux + 1)
      const vy1 = Math.min(S - 1, vy + 1)
      const i = (y * W + x) * 4
      for (let c = 0; c < 3; c++) {
        const o = c * plane
        const val =
          (face[o + vy * S + ux] * (1 - fx) + face[o + vy * S + ux1] * fx) * (1 - fy) +
          (face[o + vy1 * S + ux] * (1 - fx) + face[o + vy1 * S + ux1] * fx) * fy
        const p = Math.max(0, Math.min(255, (val + 1) * 127.5))
        rgba[i + c] = Math.round(rgba[i + c] * (1 - a) + p * a)
      }
    }
  }
}
