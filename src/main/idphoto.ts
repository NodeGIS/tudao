// ID photos, engine side: find the face (YuNet), level the head, cut the person out and
// clean the hair edges. Framing, background colour and beauty are done live in the renderer.

export type Pt = [number, number]

export interface Face {
  /** Box around the face, image pixels. */
  x: number
  y: number
  w: number
  h: number
  score: number
  /** Eye on the image's left, eye on the image's right, nose tip, mouth corners (image left, right). */
  eyeL: Pt
  eyeR: Pt
  nose: Pt
  mouthL: Pt
  mouthR: Pt
}

export const YUNET_SIZE = 640
const STRIDES = [8, 16, 32]

/**
 * YuNet (2023mar) outputs, one set per stride: cls / obj scores, box offsets and 5 landmarks per
 * grid cell. Coordinates come back in the 640 × 640 input; `k` scales them to the image.
 */
export function decodeYunet(out: Record<string, Float32Array>, k: number, minScore = 0.6): Face[] {
  const faces: Face[] = []
  for (const s of STRIDES) {
    const cols = YUNET_SIZE / s
    const cls = out[`cls_${s}`]
    const obj = out[`obj_${s}`]
    const box = out[`bbox_${s}`]
    const kps = out[`kps_${s}`]
    const n = cols * cols
    for (let i = 0; i < n; i++) {
      const c = Math.min(1, Math.max(0, cls[i]))
      const o = Math.min(1, Math.max(0, obj[i]))
      const score = Math.sqrt(c * o)
      if (score < minScore) continue
      const r = Math.floor(i / cols)
      const col = i % cols
      const cx = (col + box[i * 4]) * s
      const cy = (r + box[i * 4 + 1]) * s
      const w = Math.exp(box[i * 4 + 2]) * s
      const h = Math.exp(box[i * 4 + 3]) * s
      const lm: Pt[] = []
      for (let j = 0; j < 5; j++) lm.push([(kps[i * 10 + j * 2] + col) * s * k, (kps[i * 10 + j * 2 + 1] + r) * s * k])
      const [e1, e2] = lm[0][0] < lm[1][0] ? [lm[0], lm[1]] : [lm[1], lm[0]]
      const [m1, m2] = lm[3][0] < lm[4][0] ? [lm[3], lm[4]] : [lm[4], lm[3]]
      faces.push({ x: (cx - w / 2) * k, y: (cy - h / 2) * k, w: w * k, h: h * k, score, eyeL: e1, eyeR: e2, nose: lm[2], mouthL: m1, mouthR: m2 })
    }
  }
  // Non-maximum suppression.
  faces.sort((a, b) => b.score - a.score)
  const kept: Face[] = []
  for (const f of faces) {
    if (kept.every((g) => iou(f, g) < 0.3)) kept.push(f)
  }
  return kept
}

function iou(a: Face, b: Face): number {
  const x1 = Math.max(a.x, b.x)
  const y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.w, b.x + b.w)
  const y2 = Math.min(a.y + a.h, b.y + b.h)
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  return i / (a.w * a.h + b.w * b.h - i)
}

/** Rotate a point by `deg` (clockwise, y down) around `c`, then shift by `d`. */
export function rotPt(p: Pt, deg: number, c: Pt, d: Pt): Pt {
  const a = (deg * Math.PI) / 180
  const x = p[0] - c[0]
  const y = p[1] - c[1]
  return [Math.cos(a) * x - Math.sin(a) * y + d[0], Math.sin(a) * x + Math.cos(a) * y + d[1]]
}

// Box blur of a float plane (separable, running sums, edges clamped).
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return src.slice()
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  const n = 2 * r + 1
  for (let y = 0; y < h; y++) {
    const row = y * w
    let acc = 0
    for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / n
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)]
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0
    for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]
    }
  }
  return out
}

/**
 * Foreground colour at soft edges (hair), so the old background doesn't show as a halo on the
 * new one. "Approximate fast foreground colour estimation" (Forte & Pitié 2021): blur fusion,
 * a coarse pass then a fine one. Writes the colours back into `rgba` (alpha untouched).
 */
export function decontaminate(rgba: Buffer, W: number, H: number, scale: number): void {
  const n = W * H
  const A = new Float32Array(n)
  const I = [new Float32Array(n), new Float32Array(n), new Float32Array(n)]
  for (let i = 0; i < n; i++) {
    A[i] = rgba[i * 4 + 3] / 255
    for (let c = 0; c < 3; c++) I[c][i] = rgba[i * 4 + c] / 255
  }
  let F = I.map((p) => p.slice())
  let B = I.map((p) => p.slice())
  for (const r of [Math.max(4, Math.round(90 * scale)), Math.max(2, Math.round(6 * scale))]) {
    const bA = boxBlur(A, W, H, r)
    const inv = new Float32Array(n)
    for (let i = 0; i < n; i++) inv[i] = 1 - A[i]
    const bInv = boxBlur(inv, W, H, r)
    const nF: Float32Array[] = []
    const nB: Float32Array[] = []
    for (let c = 0; c < 3; c++) {
      const fa = new Float32Array(n)
      const bb = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        fa[i] = F[c][i] * A[i]
        bb[i] = B[c][i] * inv[i]
      }
      const bF = boxBlur(fa, W, H, r)
      const bB = boxBlur(bb, W, H, r)
      const f = new Float32Array(n)
      const b = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const fb = bF[i] / (bA[i] + 1e-5)
        const bg = bB[i] / (bInv[i] + 1e-5)
        const a = A[i]
        f[i] = Math.min(1, Math.max(0, fb + a * (I[c][i] - a * fb - (1 - a) * bg)))
        b[i] = Math.min(1, Math.max(0, bg + (1 - a) * (I[c][i] - a * fb - (1 - a) * bg)))
      }
      nF.push(f)
      nB.push(b)
    }
    F = nF
    B = nB
  }
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3]
    if (a === 0 || a === 255) continue
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(F[c][i] * 255)
  }
}

/**
 * Top of the head. Walk up from the eyes through the middle of the face until the cut-out
 * thins out, so a backpack or another person above doesn't count. Bounded by face proportions
 * (crown-to-eyes is about 0.8–1.5 × eyes-to-chin, hair included).
 */
export function crownY(alpha: Uint8Array, W: number, H: number, face: Face, chin: number): { y: number; guessed: boolean } {
  const eyeY = (face.eyeL[1] + face.eyeR[1]) / 2
  const ec = Math.max(1, chin - eyeY)
  const cx = face.x + face.w / 2
  const a = Math.max(0, Math.round(cx - face.w * 0.3))
  const b = Math.min(W - 1, Math.round(cx + face.w * 0.3))
  const need = Math.max(2, (b - a + 1) * 0.25)
  const hi = Math.max(0, Math.round(eyeY - ec * 1.5))
  const lo = Math.round(eyeY - ec * 0.8)
  let y = Math.min(H - 1, Math.round(eyeY))
  for (; y > 0; y--) {
    let n = 0
    for (let x = a; x <= b; x++) if (alpha[(y - 1) * W + x] > 128) n++
    if (n < need) break
    if (y < hi) break
  }
  if (y >= hi && y <= lo) return { y, guessed: false }
  return { y: Math.max(0, Math.round(eyeY - ec * 1.1)), guessed: true }
}

export interface IdPrep {
  /** Cut-out person, levelled, as PNG. */
  png: Buffer
  width: number
  height: number
  /** In the cut-out's pixels. */
  face: Face
  crown: number
  chin: number
  /** Crown came from face proportions, not the cut-out. */
  crownGuessed: boolean
  /** How much the head was turned to level the eyes, degrees. */
  angle: number
  /** True when the photo is cut off close below the chin (shoulders may come out short). */
  shortBottom: boolean
  faces: number
}
