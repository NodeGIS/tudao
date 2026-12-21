// ID card copy: front and back of a card at real size on one A4 page, like a photocopy.
// composeIdCopy runs in the image worker (see worker.ts).
import type { ImageResult } from '../../preload'
import { canvas, encodePng } from './canvas'

// A4 at 300 dpi, and an ID-1 card (85.6 × 54 mm) at the same scale.
const PAGE_W = 2480
const PAGE_H = 3508
const CARD_W = Math.round((85.6 / 25.4) * 300)
const CARD_H = Math.round((54 / 25.4) * 300)
// ID-1 corner radius is 3.18 mm; clipping to it hides the desk showing at the corners.
const CARD_R = Math.round((3.18 / 25.4) * 300)

async function bitmap(img: ImageResult): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([img.data as BlobPart], { type: 'image/png' }))
}

/** Draw one side into the card box; turned to landscape, stretched only if it is nearly card shaped. */
function drawCard(ctx: CanvasRenderingContext2D, bmp: ImageBitmap, x: number, y: number, trim: number): void {
  const portrait = bmp.height > bmp.width
  const w = portrait ? bmp.height : bmp.width
  const h = portrait ? bmp.width : bmp.height
  let dw = CARD_W
  let dh = CARD_H
  // A photo that wasn't cropped to the card is fitted inside instead of squashed.
  if (Math.abs(w / h / (CARD_W / CARD_H) - 1) > 0.15) {
    const k = Math.min(CARD_W / w, CARD_H / h)
    dw = w * k
    dh = h * k
  }
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(x + (CARD_W - dw) / 2, y + (CARD_H - dh) / 2, dw, dh, dw === CARD_W ? CARD_R : 0)
  ctx.clip()
  ctx.translate(x + CARD_W / 2, y + CARD_H / 2)
  if (portrait) ctx.rotate(-Math.PI / 2)
  // `trim` cuts a sliver off each edge: found card edges can sit a little outside rounded corners.
  const sx = bmp.width * trim
  const sy = bmp.height * trim
  const sw = bmp.width - 2 * sx
  const sh = bmp.height - 2 * sy
  if (portrait) ctx.drawImage(bmp, sx, sy, sw, sh, -dh / 2, -dw / 2, dh, dw)
  else ctx.drawImage(bmp, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh)
  ctx.restore()
}

/** Repeat `note` slanted across the card, light enough to read the card through it. */
function drawNote(ctx: CanvasRenderingContext2D, note: string, x: number, y: number): void {
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, CARD_W, CARD_H)
  ctx.clip()
  ctx.translate(x + CARD_W / 2, y + CARD_H / 2)
  ctx.rotate(-Math.PI / 9)
  ctx.font = `bold 46px 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = 'rgba(70, 70, 70, 0.32)'
  const step = ctx.measureText(note).width + 90
  for (let row = -3; row <= 3; row++)
    for (let col = -3; col <= 3; col++) ctx.fillText(note, col * step + (row % 2) * (step / 2), row * 120)
  ctx.restore()
}

/** Sides come with `found`: whether the card edges were found (then a sliver is trimmed). */
export async function composeIdCopy(
  front: ImageResult & { found: boolean },
  back: (ImageResult & { found: boolean }) | null,
  note: string
): Promise<ImageResult> {
  const [cv, ctx] = canvas(PAGE_W, PAGE_H)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, PAGE_W, PAGE_H)
  const x = Math.round((PAGE_W - CARD_W) / 2)
  const gap = 280
  const top = back ? Math.round(PAGE_H * 0.36 - CARD_H - gap / 2) : Math.round(PAGE_H * 0.3 - CARD_H / 2)
  const sides = back ? [front, back] : [front]
  for (let i = 0; i < sides.length; i++) {
    const y = top + i * (CARD_H + gap)
    const bmp = await bitmap(sides[i])
    drawCard(ctx, bmp, x, y, sides[i].found ? 0.025 : 0)
    bmp.close()
    if (note.trim()) drawNote(ctx, note.trim(), x, y)
    // Thin outline to cut along.
    ctx.strokeStyle = '#c8c8c8'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.roundRect(x - 1, y - 1, CARD_W + 2, CARD_H + 2, CARD_R)
    ctx.stroke()
  }
  return encodePng(cv)
}
