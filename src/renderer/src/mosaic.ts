// Adding a mosaic: pixelate or blur the picture where the mask is painted.
// renderMosaic runs in the image worker (see worker.ts).
import type { ImageResult } from '../../preload'
import { canvas, decode, encodePng } from './canvas'

export type MosaicStyle = 'pixel' | 'blur'

export interface MosaicOptions {
  style: MosaicStyle
  /** Strength 1…100; turned into a block size / blur radius relative to the picture. */
  strength: number
}

export const MOSAIC_DEFAULTS: MosaicOptions = { style: 'pixel', strength: 40 }

/** Block size in pixels for this picture: a fixed share of its short side, at least 4 px. */
export function mosaicBlock(o: MosaicOptions, W: number, H: number): number {
  return Math.max(4, Math.round(Math.min(W, H) * (0.006 + o.strength * 0.0006)))
}

/** The picture with a mosaic where `mask` (image sized, painted pixels opaque) is set, as a PNG. */
export async function renderMosaic(data: Uint8Array, W: number, H: number, mask: ImageBitmap, o: MosaicOptions): Promise<ImageResult> {
  const img = await decode(data)
  const [cv, ctx] = canvas(W, H, { willReadFrequently: true })
  ctx.drawImage(img, 0, 0)
  const [, mc] = canvas(W, H, { willReadFrequently: true })
  mc.drawImage(mask, 0, 0, W, H)
  const m = mc.getImageData(0, 0, W, H).data
  const s = mosaicBlock(o, W, H)

  if (o.style === 'pixel') {
    // Whole blocks: any block the mask touches becomes its average colour.
    const px = ctx.getImageData(0, 0, W, H)
    const d = px.data
    for (let by = 0; by < H; by += s) {
      for (let bx = 0; bx < W; bx += s) {
        const ex = Math.min(W, bx + s)
        const ey = Math.min(H, by + s)
        let hit = false
        for (let y = by; y < ey && !hit; y++) for (let x = bx; x < ex; x++) if (m[(y * W + x) * 4 + 3] > 0) ((hit = true), (x = ex))
        if (!hit) continue
        let r = 0
        let g = 0
        let b = 0
        let n = 0
        for (let y = by; y < ey; y++)
          for (let x = bx; x < ex; x++) {
            const k = (y * W + x) * 4
            r += d[k]
            g += d[k + 1]
            b += d[k + 2]
            n++
          }
        r /= n
        g /= n
        b /= n
        for (let y = by; y < ey; y++)
          for (let x = bx; x < ex; x++) {
            const k = (y * W + x) * 4
            d[k] = r
            d[k + 1] = g
            d[k + 2] = b
          }
      }
    }
    ctx.putImageData(px, 0, 0)
  } else {
    // Heavy blur through the mask, with a soft edge.
    const [blur, bc] = canvas(W, H)
    bc.filter = `blur(${Math.max(2, s * 0.8)}px)`
    bc.drawImage(mask, 0, 0)
    bc.filter = 'none'
    bc.globalCompositeOperation = 'source-in'
    // Blur the picture on its own canvas (padded by edge copies would be nicer; a slight
    // darkening at the very border of the picture is all that is lost).
    const [pic, pc] = canvas(W, H)
    pc.filter = `blur(${s}px)`
    pc.drawImage(img, 0, 0)
    bc.drawImage(pic, 0, 0)
    ctx.drawImage(blur, 0, 0)
  }
  img.close()
  mask.close()
  return encodePng(cv)
}
