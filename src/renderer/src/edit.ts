// Basic image editing: rotate / flip / straighten, crop, and colour adjustments.
// The same drawing code runs for the live preview (small bitmap) and for "apply" (full size),
// so what you see is what you get.
import type { ImageResult } from '../../preload'
import { canvas, decode, encodePng } from './canvas'

export type Rot = 0 | 90 | 180 | 270

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type Aspect = 'free' | 'orig' | '1:1' | '4:3' | '3:4' | '3:2' | '2:3' | '16:9' | '9:16'

export interface EditParams {
  rot: Rot
  flipH: boolean
  flipV: boolean
  /** Straighten angle in degrees, -45..45. The image zooms in so no empty corners show. */
  angle: number
  /** In oriented-image pixels (after rotate/flip/straighten). null = whole image. */
  crop: Rect | null
  aspect: Aspect
  /** -100..100, 0 = unchanged. */
  brightness: number
  contrast: number
  saturation: number
  warmth: number
}

export const NO_EDIT: EditParams = {
  rot: 0,
  flipH: false,
  flipV: false,
  angle: 0,
  crop: null,
  aspect: 'free',
  brightness: 0,
  contrast: 0,
  saturation: 0,
  warmth: 0
}

export const WARMTH_FILTER_ID = 'pf-warmth'

/** Size of the image after rotate/flip/straighten (straighten keeps the size, it zooms in). */
export function oriented(W: number, H: number, rot: Rot): { w: number; h: number } {
  return rot === 90 || rot === 270 ? { w: H, h: W } : { w: W, h: H }
}

export function aspectRatio(a: Aspect, W: number, H: number): number | null {
  if (a === 'free') return null
  if (a === 'orig') return W / H
  const [x, y] = a.split(':').map(Number)
  return x / y
}

export function hasGeometry(p: EditParams): boolean {
  return p.rot !== 0 || p.flipH || p.flipV || p.angle !== 0
}

export function hasAdjust(p: EditParams): boolean {
  return p.brightness !== 0 || p.contrast !== 0 || p.saturation !== 0 || p.warmth !== 0
}

export function isCropped(p: EditParams, W: number, H: number): boolean {
  if (!p.crop) return false
  const o = oriented(W, H, p.rot)
  const c = roundRect(p.crop)
  return c.x !== 0 || c.y !== 0 || c.w !== o.w || c.h !== o.h
}

export function hasChanges(p: EditParams, W: number, H: number): boolean {
  return hasGeometry(p) || hasAdjust(p) || isCropped(p, W, H)
}

export function roundRect(r: Rect): Rect {
  const x = Math.round(r.x)
  const y = Math.round(r.y)
  return { x, y, w: Math.max(1, Math.round(r.x + r.w) - x), h: Math.max(1, Math.round(r.y + r.h) - y) }
}

/** CSS / canvas filter for the colour adjustments. Warmth is an SVG filter, only used on screen. */
export function filterString(p: EditParams, withWarmth = true): string {
  const f: string[] = []
  if (p.brightness) f.push(`brightness(${(1 + p.brightness / 100).toFixed(3)})`)
  if (p.contrast) f.push(`contrast(${(1 + p.contrast / 100).toFixed(3)})`)
  if (p.saturation) f.push(`saturate(${(1 + p.saturation / 100).toFixed(3)})`)
  if (p.warmth && withWarmth) f.push(`url(#${WARMTH_FILTER_ID})`)
  return f.length ? f.join(' ') : 'none'
}

function warmthGains(warmth: number): [number, number, number] {
  const t = warmth / 100
  return [1 + 0.16 * t, 1 + 0.03 * t, 1 - 0.16 * t]
}

/** feColorMatrix values for the warmth filter: warmer = more red, less blue. */
export function warmthMatrix(warmth: number): string {
  const [r, g, b] = warmthGains(warmth)
  return `${r} 0 0 0 0  0 ${g} 0 0 0  0 0 ${b} 0 0  0 0 0 1 0`
}

/** How much the image is scaled up so a rotation by `deg` leaves no empty corners. */
function straightenZoom(w: number, h: number, deg: number): number {
  const a = Math.abs((deg * Math.PI) / 180)
  const c = Math.cos(a)
  const s = Math.sin(a)
  const k = Math.min(w / (w * c + h * s), h / (w * s + h * c))
  return 1 / k
}

/**
 * Draws the source with rotate/flip/straighten applied. The context must already be set up in
 * oriented-image pixel coordinates (any extra scale or crop offset applied by the caller).
 */
export function drawGeometry(ctx: CanvasRenderingContext2D, src: CanvasImageSource, p: EditParams, W: number, H: number): void {
  const o = oriented(W, H, p.rot)
  ctx.save()
  ctx.translate(o.w / 2, o.h / 2)
  if (p.angle) {
    ctx.rotate((p.angle * Math.PI) / 180)
    const z = straightenZoom(o.w, o.h, p.angle)
    ctx.scale(z, z)
  }
  ctx.scale(p.flipH ? -1 : 1, p.flipV ? -1 : 1)
  if (p.rot) ctx.rotate((p.rot * Math.PI) / 180)
  ctx.drawImage(src, -W / 2, -H / 2, W, H)
  ctx.restore()
}

/** Largest rect with ratio `r` centred in the image. */
export function centeredRect(r: number, w: number, h: number): Rect {
  const cw = Math.min(w, h * r)
  const ch = cw / r
  return { x: (w - cw) / 2, y: (h - ch) / 2, w: cw, h: ch }
}

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const MIN = 8

/** New crop rect when dragging `handle` of `r` to point (px, py), inside a W×H image. */
export function resizeCrop(r: Rect, handle: Handle, px: number, py: number, W: number, H: number, ratio: number | null): Rect {
  let x0 = r.x
  let y0 = r.y
  let x1 = r.x + r.w
  let y1 = r.y + r.h
  px = Math.min(W, Math.max(0, px))
  py = Math.min(H, Math.max(0, py))
  if (handle.includes('w')) x0 = Math.min(px, x1 - MIN)
  if (handle.includes('e')) x1 = Math.max(px, x0 + MIN)
  if (handle.includes('n')) y0 = Math.min(py, y1 - MIN)
  if (handle.includes('s')) y1 = Math.max(py, y0 + MIN)
  if (!ratio) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }

  let w = x1 - x0
  let h = y1 - y0
  if (handle.length === 2) {
    // Corner: keep the opposite corner fixed, shrink whichever side breaks the ratio.
    if (w / h > ratio) w = h * ratio
    else h = w / ratio
    if (handle.includes('w')) x0 = x1 - w
    else x1 = x0 + w
    if (handle.includes('n')) y0 = y1 - h
    else y1 = y0 + h
    return { x: x0, y: y0, w, h }
  }
  if (handle === 'e' || handle === 'w') {
    // Side: the other dimension follows, centred on the old centre and kept inside the image.
    const cy = r.y + r.h / 2
    const maxH = 2 * Math.min(cy, H - cy)
    h = w / ratio
    if (h > maxH) {
      h = maxH
      w = h * ratio
      if (handle === 'w') x0 = x1 - w
      else x1 = x0 + w
    }
    return { x: x0, y: cy - h / 2, w, h }
  }
  const cx = r.x + r.w / 2
  const maxW = 2 * Math.min(cx, W - cx)
  w = h * ratio
  if (w > maxW) {
    w = maxW
    h = w / ratio
    if (handle === 'n') y0 = y1 - h
    else y1 = y0 + h
  }
  return { x: cx - w / 2, y: y0, w, h }
}

/** Rotation by ±90° keeps the crop on the same part of the picture. W×H = oriented size before. */
export function rotateCrop(r: Rect | null, dir: 1 | -1, W: number, H: number): Rect | null {
  if (!r) return null
  return dir === 1 ? { x: H - r.y - r.h, y: r.x, w: r.h, h: r.w } : { x: r.y, y: W - r.x - r.w, w: r.h, h: r.w }
}

export function flipCrop(r: Rect | null, horiz: boolean, W: number, H: number): Rect | null {
  if (!r) return null
  return horiz ? { ...r, x: W - r.x - r.w } : { ...r, y: H - r.y - r.h }
}

export function swapAspect(a: Aspect): Aspect {
  if (a === 'free' || a === 'orig' || a === '1:1') return a
  const [x, y] = a.split(':')
  return `${y}:${x}` as Aspect
}

/** Moves `r` by (dx, dy), kept inside the image. */
export function moveCrop(r: Rect, dx: number, dy: number, W: number, H: number): Rect {
  return { ...r, x: Math.min(W - r.w, Math.max(0, r.x + dx)), y: Math.min(H - r.h, Math.max(0, r.y + dy)) }
}

// A small copy of the current image used for the live preview, cached per image.
const PREVIEW_MAX = 2400
let previewCache: { url: string; bmp: ImageBitmap } | null = null

export async function previewBitmap(url: string, data: Uint8Array, W: number, H: number): Promise<ImageBitmap> {
  if (previewCache?.url === url) return previewCache.bmp
  const s = Math.min(1, PREVIEW_MAX / Math.max(W, H))
  // Decoded and shrunk straight from the file bytes, off the window's thread.
  const bmp = await decode(data, {
    resizeWidth: Math.max(1, Math.round(W * s)),
    resizeHeight: Math.max(1, Math.round(H * s)),
    resizeQuality: 'high'
  })
  previewCache?.bmp.close()
  previewCache = { url, bmp }
  return bmp
}

/** Renders the edit at full resolution and returns a PNG. Runs in the image worker. */
export async function renderEdit(data: Uint8Array, W: number, H: number, p: EditParams): Promise<ImageResult> {
  const img = await decode(data)
  const o = oriented(W, H, p.rot)
  const c = roundRect(p.crop ?? { x: 0, y: 0, w: o.w, h: o.h })
  const [cv, ctx] = canvas(c.w, c.h)
  ctx.imageSmoothingQuality = 'high'
  ctx.filter = filterString(p, false)
  ctx.translate(-c.x, -c.y)
  drawGeometry(ctx, img, p, W, H)
  if (p.warmth) {
    // Same matrix as the on-screen SVG filter, applied after the other adjustments.
    const [gr, gg, gb] = warmthGains(p.warmth)
    const d = ctx.getImageData(0, 0, c.w, c.h)
    const px = d.data
    for (let i = 0; i < px.length; i += 4) {
      px[i] = px[i] * gr
      px[i + 1] = px[i + 1] * gg
      px[i + 2] = px[i + 2] * gb
    }
    ctx.putImageData(d, 0, 0)
  }
  img.close()
  return encodePng(cv)
}
