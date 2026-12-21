// ID photos, renderer side: framing to a preset size, background colour, light beauty and the
// print sheet. The engine has already found the face and cut the person out (see main/idphoto.ts).
import type { IdPrep, ImageResult } from '../../preload'
import { canvas as offscreen, encodePng } from './canvas'

export interface IdPreset {
  id: string
  label: string
  /** Printed size, for the label. */
  mm: string
  /** Pixels at 300 dpi. */
  w: number
  h: number
  /** Crown-to-chin height as a share of the photo height. */
  head: number
  /** Gap above the crown as a share of the photo height. */
  top: number
}

export const ID_PRESETS: IdPreset[] = [
  { id: '1in', label: '一寸', mm: '25×35 mm', w: 295, h: 413, head: 0.6, top: 0.09 },
  { id: '1in-s', label: '小一寸', mm: '22×32 mm', w: 260, h: 378, head: 0.6, top: 0.09 },
  { id: '1in-l', label: '大一寸', mm: '33×48 mm', w: 390, h: 567, head: 0.62, top: 0.08 },
  { id: '2in', label: '二寸', mm: '35×49 mm', w: 413, h: 579, head: 0.58, top: 0.09 },
  { id: '2in-s', label: '小二寸', mm: '35×45 mm', w: 413, h: 531, head: 0.6, top: 0.09 },
  { id: 'idcard', label: '身份证', mm: '26×32 mm', w: 358, h: 441, head: 0.64, top: 0.08 },
  { id: 'passport', label: '护照 / 港澳通行证', mm: '33×48 mm', w: 390, h: 567, head: 0.64, top: 0.08 },
  { id: 'us-visa', label: '美国签证', mm: '51×51 mm', w: 600, h: 600, head: 0.6, top: 0.1 }
]

export const ID_BGS: { value: string; label: string }[] = [
  { value: '#ffffff', label: '白色' },
  { value: '#438edb', label: '蓝色' },
  { value: '#d9001b', label: '红色' },
  { value: '#e8e8e8', label: '浅灰' }
]

export interface IdOptions {
  preset: string
  bg: string
  /** Head size relative to the preset, percent (−20 … 20). */
  size: number
  /** Move the person down (+) or up (−), percent of the photo height. */
  offset: number
  /** Skin smoothing and brightening, 0 … 100. */
  smooth: number
  whiten: number
  /** A 6-inch print sheet with as many copies as fit. */
  sheet: boolean
}

export const ID_DEFAULTS: IdOptions = { preset: '1in', bg: '#438edb', size: 0, offset: 0, smooth: 30, whiten: 15, sheet: false }

export const idPreset = (id: string): IdPreset => ID_PRESETS.find((p) => p.id === id) ?? ID_PRESETS[0]

// 6-inch photo paper (152 × 102 mm) at 300 dpi.
const SHEET_W = 1800
const SHEET_H = 1200
const SHEET_GAP = 24
const SHEET_MARGIN = 40

interface Layout {
  W: number
  H: number
  cols: number
  rows: number
}

/** Fit as many copies as possible on the sheet, landscape or portrait. */
export function sheetLayout(p: IdPreset): Layout {
  const fit = (W: number, H: number): Layout => ({
    W,
    H,
    cols: Math.max(1, Math.floor((W - 2 * SHEET_MARGIN + SHEET_GAP) / (p.w + SHEET_GAP))),
    rows: Math.max(1, Math.floor((H - 2 * SHEET_MARGIN + SHEET_GAP) / (p.h + SHEET_GAP)))
  })
  const a = fit(SHEET_W, SHEET_H)
  const b = fit(SHEET_H, SHEET_W)
  return b.cols * b.rows > a.cols * a.rows ? b : a
}

/** Size of what will be made: one photo, or the whole sheet. */
export function idOutSize(o: IdOptions): { w: number; h: number } {
  const p = idPreset(o.preset)
  if (!o.sheet) return { w: p.w, h: p.h }
  const l = sheetLayout(p)
  return { w: l.W, h: l.H }
}

const bitmaps = new WeakMap<Uint8Array, Promise<ImageBitmap>>()
/** The cut-out person, decoded once. */
export function personBitmap(prep: IdPrep): Promise<ImageBitmap> {
  let b = bitmaps.get(prep.data)
  if (!b) {
    b = createImageBitmap(new Blob([prep.data], { type: 'image/png' }), { premultiplyAlpha: 'none' })
    bitmaps.set(prep.data, b)
  }
  return b
}

const canvas = (w: number, h: number) => offscreen(w, h, { willReadFrequently: true })

// Box mean of a float plane (separable running sums, edges clamped).
function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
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

const soft = (v: number, lo: number, hi: number, edge: number): number =>
  v < lo - edge || v > hi + edge ? 0 : v < lo ? (v - lo + edge) / edge : v > hi ? (hi + edge - v) / edge : 1

/**
 * Light beauty on skin only: an edge-keeping smooth (guided filter, so eyes, brows and lips
 * stay sharp) and a gentle brightening. Skin = skin-coloured pixels in and around the face.
 * Nothing is reshaped, so the person still looks like themself.
 */
function beautify(img: ImageData, face: { x: number; y: number; w: number; h: number }, smooth: number, whiten: number): void {
  if (smooth <= 0 && whiten <= 0) return
  const { width: w, height: h, data } = img
  const n = w * h
  const cx = face.x + face.w / 2
  const cy = face.y + face.h * 0.55
  const rx = face.w * 0.68
  const ry = face.h * 0.85
  let mask = new Float32Array(n)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const a = data[i * 4 + 3] / 255
      if (a === 0) continue
      const d = Math.hypot((x - cx) / rx, (y - cy) / ry)
      const near = d < 0.85 ? 1 : d > 1.15 ? 0 : (1.15 - d) / 0.3
      if (near === 0) continue
      const r = data[i * 4]
      const g = data[i * 4 + 1]
      const b = data[i * 4 + 2]
      const cr = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b
      const cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b
      mask[i] = a * near * soft(cr, 135, 172, 8) * soft(cb, 80, 125, 8)
    }
  }
  const r0 = Math.max(1, Math.round(face.w * 0.02))
  mask = boxMean(mask, w, h, r0)

  const ks = smooth / 100
  const kw = whiten / 100
  const r = Math.max(2, Math.round(face.w * 0.045))
  const eps = (0.015 + 0.075 * ks) ** 2
  const amount = Math.min(1, ks * 1.6)
  const I = new Float32Array(n)
  const II = new Float32Array(n)
  for (let c = 0; c < 3; c++) {
    let q: Float32Array | null = null
    if (amount > 0) {
      for (let i = 0; i < n; i++) {
        const v = data[i * 4 + c] / 255
        I[i] = v
        II[i] = v * v
      }
      // Self-guided filter: q = a·I + b, with a = var / (var + eps).
      const mI = boxMean(I, w, h, r)
      const mII = boxMean(II, w, h, r)
      const A = new Float32Array(n)
      const B = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const v = mII[i] - mI[i] * mI[i]
        A[i] = v / (v + eps)
        B[i] = mI[i] - A[i] * mI[i]
      }
      const mA = boxMean(A, w, h, r)
      const mB = boxMean(B, w, h, r)
      q = new Float32Array(n)
      for (let i = 0; i < n; i++) q[i] = mA[i] * I[i] + mB[i]
    }
    for (let i = 0; i < n; i++) {
      const m = mask[i]
      if (m < 0.004) continue
      let v = data[i * 4 + c] / 255
      if (q) v += (q[i] - v) * m * amount
      // Lift the mid-tones a little, more on darker skin pixels, never clipping highlights.
      if (kw > 0) v += kw * 0.32 * m * v * (1 - v) * 1.6
      data[i * 4 + c] = Math.max(0, Math.min(255, Math.round(v * 255)))
    }
  }
}

/** One photo at the preset size, background included. */
export function drawIdPhoto(person: ImageBitmap, prep: IdPrep, o: IdOptions): OffscreenCanvas {
  const p = idPreset(o.preset)
  const { w, h } = p
  const head = Math.max(1, prep.chin - prep.crown)
  const s = (p.head * h * (1 + o.size / 100)) / head
  const ex = (prep.face.eyeL[0] + prep.face.eyeR[0]) / 2
  const tx = w / 2 - ex * s
  const ty = (p.top + o.offset / 100) * h - prep.crown * s

  // The person on a transparent layer first, so beauty only sees the person.
  const [layer, lc] = canvas(w, h)
  lc.imageSmoothingEnabled = true
  lc.imageSmoothingQuality = 'high'
  lc.drawImage(person, tx, ty, person.width * s, person.height * s)
  // A photo cut off above the bottom edge: carry the last rows down so the shoulders reach it.
  const bottom = ty + person.height * s
  if (bottom < h) lc.drawImage(person, 0, person.height - 2, person.width, 2, tx, bottom - 1, person.width * s, h - bottom + 1)

  const img = lc.getImageData(0, 0, w, h)
  const f = prep.face
  beautify(img, { x: tx + f.x * s, y: ty + f.y * s, w: f.w * s, h: f.h * s }, o.smooth, o.whiten)
  lc.putImageData(img, 0, 0)

  const [out, oc] = canvas(w, h)
  oc.fillStyle = o.bg
  oc.fillRect(0, 0, w, h)
  oc.drawImage(layer, 0, 0)
  return out
}

/** What the tool makes: one photo, or a 6-inch sheet of them with cut guides. */
export function drawIdOutput(person: ImageBitmap, prep: IdPrep, o: IdOptions): OffscreenCanvas {
  const one = drawIdPhoto(person, prep, o)
  if (!o.sheet) return one
  const p = idPreset(o.preset)
  const l = sheetLayout(p)
  const [cv, ctx] = canvas(l.W, l.H)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, l.W, l.H)
  const gw = l.cols * p.w + (l.cols - 1) * SHEET_GAP
  const gh = l.rows * p.h + (l.rows - 1) * SHEET_GAP
  const x0 = Math.round((l.W - gw) / 2)
  const y0 = Math.round((l.H - gh) / 2)
  ctx.strokeStyle = '#c8c8c8'
  ctx.lineWidth = 1
  for (let r = 0; r < l.rows; r++) {
    for (let c = 0; c < l.cols; c++) {
      const x = x0 + c * (p.w + SHEET_GAP)
      const y = y0 + r * (p.h + SHEET_GAP)
      ctx.drawImage(one, x, y)
      ctx.strokeRect(x - 0.5, y - 0.5, p.w + 1, p.h + 1)
    }
  }
  return cv
}

// ---------- PNG with a 300 dpi tag, so print shops get the right physical size ----------

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(b: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function withDpi(png: Uint8Array, dpi: number): Uint8Array {
  const ppm = Math.round(dpi / 0.0254)
  const chunk = new Uint8Array(21)
  const v = new DataView(chunk.buffer)
  v.setUint32(0, 9)
  chunk.set([0x70, 0x48, 0x59, 0x73], 4) // pHYs
  v.setUint32(8, ppm)
  v.setUint32(12, ppm)
  chunk[16] = 1 // unit: metre
  v.setUint32(17, crc32(chunk.subarray(4, 17)))
  // Right after IHDR (8-byte signature + 25-byte IHDR chunk).
  const out = new Uint8Array(png.length + chunk.length)
  out.set(png.subarray(0, 33))
  out.set(chunk, 33)
  out.set(png.subarray(33), 33 + chunk.length)
  return out
}

/** Runs in the image worker (see worker.ts). */
export async function renderIdPhoto(prep: IdPrep, o: IdOptions): Promise<ImageResult> {
  const person = await personBitmap(prep)
  const r = await encodePng(drawIdOutput(person, prep, o))
  return { ...r, data: withDpi(r.data, 300) }
}
