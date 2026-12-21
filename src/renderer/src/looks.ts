// Ready-made looks for a cut-out subject: product shot, blurred background, sticker.
// Runs in the image worker (see worker.ts).
import type { ImageResult } from '../../preload'
import { canvas, decode as bitmap, encodePng as encode } from './canvas'

export type Look = 'product' | 'blur' | 'sticker'

/** Box around the visible (alpha > 16) part of a cut-out. */
function subjectBox(bmp: ImageBitmap): { x: number; y: number; w: number; h: number } | null {
  const W = bmp.width
  const H = bmp.height
  const [, ctx] = canvas(W, H, { willReadFrequently: true })
  ctx.drawImage(bmp, 0, 0)
  // One 32-bit word per pixel; alpha is the top byte.
  const px = new Uint32Array(ctx.getImageData(0, 0, W, H).data.buffer)
  const on = (i: number) => px[i] >>> 24 > 16
  let x0 = W
  let x1 = -1
  let y0 = -1
  let y1 = -1
  for (let y = 0; y < H; y++) {
    const row = y * W
    let l = 0
    while (l < W && !on(row + l)) l++
    if (l === W) continue
    if (y0 < 0) y0 = y
    y1 = y
    if (l < x0) x0 = l
    // From the right, only as far as the edge found so far.
    for (let x = W - 1; x > x1; x--)
      if (on(row + x)) {
        x1 = x
        break
      }
  }
  return y0 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

/** E-commerce main image: white square, subject centred at about 80 %, soft shadow under it. */
async function product(cut: ImageBitmap, size = 800): Promise<ImageResult> {
  const box = subjectBox(cut)
  if (!box) throw new Error('抠图结果是空的，没有可用的主体')
  const [cv, ctx] = canvas(size, size)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, size, size)
  const k = Math.min((size * 0.8) / box.w, (size * 0.78) / box.h)
  const w = box.w * k
  const h = box.h * k
  const x = (size - w) / 2
  const y = (size - h) / 2 - size * 0.02
  // Contact shadow: a flat soft ellipse where the subject meets the floor.
  ctx.save()
  ctx.filter = `blur(${Math.round(size * 0.018)}px)`
  ctx.fillStyle = 'rgba(0, 0, 0, 0.22)'
  ctx.beginPath()
  ctx.ellipse(size / 2, y + h - size * 0.004, w * 0.42, Math.max(6, size * 0.022), 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(cut, box.x, box.y, box.w, box.h, x, y, w, h)
  return encode(cv)
}

/** Portrait-mode look: the original background blurred, the subject kept sharp on top. */
async function blurBg(src: ImageBitmap, cut: ImageBitmap): Promise<ImageResult> {
  const W = cut.width
  const H = cut.height
  const r = Math.max(6, Math.round(Math.max(W, H) / 70))
  const [cv, ctx] = canvas(W, H)
  // Drawn a little oversized so the blur doesn't pull in a dark border at the edges.
  ctx.filter = `blur(${r}px)`
  ctx.drawImage(src, -r * 2, -r * 2, W + r * 4, H + r * 4)
  ctx.filter = 'none'
  ctx.drawImage(cut, 0, 0)
  return encode(cv)
}

/** Sticker: white outline all round the subject, soft shadow, transparent outside. */
async function sticker(cut: ImageBitmap): Promise<ImageResult> {
  const box = subjectBox(cut)
  if (!box) throw new Error('抠图结果是空的，没有可用的主体')
  const t = Math.max(6, Math.round(Math.max(box.w, box.h) * 0.025))
  const pad = t * 3
  const W = box.w + pad * 2
  const H = box.h + pad * 2
  // White silhouette grown by t: the cut-out stamped around a circle, then filled white.
  const [shape, sctx] = canvas(W, H)
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2
    sctx.drawImage(cut, box.x, box.y, box.w, box.h, pad + Math.cos(a) * t, pad + Math.sin(a) * t, box.w, box.h)
  }
  sctx.drawImage(cut, box.x, box.y, box.w, box.h, pad, pad, box.w, box.h)
  sctx.globalCompositeOperation = 'source-in'
  sctx.fillStyle = '#ffffff'
  sctx.fillRect(0, 0, W, H)
  const [cv, ctx] = canvas(W, H)
  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.28)'
  ctx.shadowBlur = t * 1.5
  ctx.shadowOffsetY = t * 0.4
  ctx.drawImage(shape, 0, 0)
  ctx.restore()
  ctx.drawImage(cut, box.x, box.y, box.w, box.h, pad, pad, box.w, box.h)
  return encode(cv)
}

/** `cut` is the transparent cut-out; `src` the photo it came from (needed for the blur look). */
export async function renderLook(look: Look, cut: Uint8Array, src: Uint8Array): Promise<ImageResult> {
  const c = await bitmap(cut)
  try {
    if (look === 'product') return await product(c)
    if (look === 'sticker') return await sticker(c)
    const s = await bitmap(src)
    try {
      return await blurBg(s, c)
    } finally {
      s.close()
    }
  } finally {
    c.close()
  }
}

export const LOOKS: { id: Look; name: string; desc: string }[] = [
  { id: 'product', name: '商品主图', desc: '白底、居中、带投影，800 × 800，电商平台直接用' },
  { id: 'blur', name: '虚化背景', desc: '原背景虚化，主体更突出，像人像模式拍的' },
  { id: 'sticker', name: '贴纸', desc: '白色描边、透明底，做表情包和贴纸' }
]
