// Adding a watermark: text or a logo image, placed once or tiled over the picture.
// Everything is relative to the picture size, so the small on-screen preview and the
// full-size result come out the same.
import type { ImageResult } from '../../preload'
import { canvas, decode, encodePng } from './canvas'

export type WmPos = 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br' | 'custom'

export interface WmLogo {
  url: string
  name: string
  width: number
  height: number
}

export interface WmOptions {
  kind: 'text' | 'image'
  text: string
  color: string
  bold: boolean
  shadow: boolean
  /** Mark height, in % of the picture's short side. */
  size: number
  /** 0–100 */
  opacity: number
  /** Degrees, counter-clockwise positive. */
  angle: number
  layout: 'single' | 'tile'
  pos: WmPos
  /** Centre of a custom-placed mark, 0–1 of the picture size. */
  cx: number
  cy: number
  /** Space between tiles, in mark heights. */
  gap: number
  logo: WmLogo | null
}

export const WM_DEFAULTS: WmOptions = {
  kind: 'text',
  text: '',
  color: '#ffffff',
  bold: true,
  shadow: true,
  size: 5,
  opacity: 60,
  angle: 0,
  layout: 'single',
  pos: 'br',
  cx: 0.5,
  cy: 0.5,
  gap: 2.5,
  logo: null
}

const FONT = "'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', sans-serif"

/** A logo ready to draw: an <img> for the preview, a bitmap in the image worker. */
export type Logo = CanvasImageSource & { width: number; height: number }

export function wmReady(o: WmOptions): boolean {
  return o.kind === 'text' ? o.text.trim().length > 0 : !!o.logo
}

export async function loadLogo(url: string): Promise<HTMLImageElement> {
  const img = new Image()
  img.src = url
  await img.decode()
  return img
}

/** Mark size in pixels for a W × H picture (before rotation). */
function markSize(ctx: CanvasRenderingContext2D, o: WmOptions, W: number, H: number, logo: Logo | null) {
  const h = Math.max(4, (Math.min(W, H) * o.size) / 100)
  if (o.kind === 'text') {
    ctx.font = `${o.bold ? 700 : 400} ${h}px ${FONT}`
    return { w: ctx.measureText(o.text).width, h }
  }
  if (!logo) return { w: 0, h: 0 }
  // Logos are drawn a bit taller than a line of text.
  const lh = h * 2
  return { w: (lh * logo.width) / logo.height, h: lh }
}

/** Centre of a single mark: one of nine spots inside a margin, or where it was dragged. */
export function markCentre(o: WmOptions, W: number, H: number, w: number, h: number): { x: number; y: number } {
  if (o.pos === 'custom') return { x: o.cx * W, y: o.cy * H }
  const a = (o.angle * Math.PI) / 180
  // Rotated bounding box, so a turned mark still stays inside the picture.
  const bw = Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))
  const bh = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))
  const m = Math.min(W, H) * 0.035
  const col = o.pos[1] === 'l' ? 0 : o.pos[1] === 'c' ? 1 : 2
  const row = o.pos[0] === 't' ? 0 : o.pos[0] === 'm' ? 1 : 2
  const x = col === 0 ? m + bw / 2 : col === 1 ? W / 2 : W - m - bw / 2
  const y = row === 0 ? m + bh / 2 : row === 1 ? H / 2 : H - m - bh / 2
  return { x, y }
}

/** Where a single mark's centre is right now, 0–1 of the picture size (for dragging it). */
export function wmCentre(o: WmOptions, W: number, H: number): { cx: number; cy: number } {
  if (o.pos === 'custom') return { cx: o.cx, cy: o.cy }
  const ctx = document.createElement('canvas').getContext('2d')!
  const logo = o.logo ? ({ width: o.logo.width, height: o.logo.height } as Logo) : null
  const { w, h } = markSize(ctx, o, W, H, logo)
  const c = markCentre(o, W, H, w, h)
  return { cx: c.x / W, cy: c.y / H }
}

function drawMark(ctx: CanvasRenderingContext2D, o: WmOptions, w: number, h: number, logo: Logo | null): void {
  if (o.kind === 'text') {
    ctx.fillText(o.text, -w / 2, 0)
  } else if (logo) {
    ctx.drawImage(logo, -w / 2, -h / 2, w, h)
  }
}

/** Draw the watermark over whatever is already on a W × H canvas. */
export function drawWatermark(ctx: CanvasRenderingContext2D, W: number, H: number, o: WmOptions, logo: Logo | null): void {
  if (!wmReady(o) || (o.kind === 'image' && !logo)) return
  const { w, h } = markSize(ctx, o, W, H, logo)
  if (!w || !h) return
  ctx.save()
  ctx.globalAlpha = o.opacity / 100
  ctx.fillStyle = o.color
  ctx.textBaseline = 'middle'
  if (o.kind === 'text') ctx.font = `${o.bold ? 700 : 400} ${h}px ${FONT}`
  if (o.shadow) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)'
    ctx.shadowBlur = h * 0.12
    ctx.shadowOffsetY = h * 0.04
  }
  const a = (-o.angle * Math.PI) / 180
  if (o.layout === 'single') {
    const c = markCentre(o, W, H, w, h)
    ctx.translate(c.x, c.y)
    ctx.rotate(a)
    drawMark(ctx, o, w, h, logo)
  } else {
    // Rotate the whole grid around the picture centre and cover the diagonal.
    const sx = w + h * o.gap
    const sy = h * (1 + o.gap)
    const R = Math.hypot(W, H) / 2 + Math.max(sx, sy)
    ctx.translate(W / 2, H / 2)
    ctx.rotate(a)
    let row = 0
    for (let y = -R; y <= R; y += sy, row++) {
      const shift = row % 2 ? sx / 2 : 0
      for (let x = -R - shift; x <= R; x += sx) {
        ctx.save()
        ctx.translate(x, y)
        drawMark(ctx, o, w, h, logo)
        ctx.restore()
      }
    }
  }
  ctx.restore()
}

/** The picture with the watermark burned in, as a PNG. Runs in the image worker. */
export async function renderWatermark(data: Uint8Array, W: number, H: number, o: WmOptions, logo: ImageBitmap | null): Promise<ImageResult> {
  const img = await decode(data)
  const [cv, ctx] = canvas(W, H)
  ctx.drawImage(img, 0, 0)
  img.close()
  drawWatermark(ctx, W, H, o, logo)
  logo?.close()
  return encodePng(cv)
}
