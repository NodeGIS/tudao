// Shared handle to the mask canvas drawn in the viewport, used by the inspector to submit the mask.
let canvas: HTMLCanvasElement | null = null

export function bindMask(c: HTMLCanvasElement | null): void {
  canvas = c
}

export function clearMask(): void {
  if (!canvas) return
  canvas.getContext('2d')!.clearRect(0, 0, canvas.width, canvas.height)
}

// The painted mask plus any extra rectangles (detected text), as a PNG. The visible canvas is left as is.
export async function maskPng(rects: { x: number; y: number; w: number; h: number }[] = []): Promise<Uint8Array | null> {
  if (!canvas) return null
  let src = canvas
  if (rects.length) {
    src = document.createElement('canvas')
    src.width = canvas.width
    src.height = canvas.height
    const ctx = src.getContext('2d')!
    ctx.drawImage(canvas, 0, 0)
    ctx.fillStyle = '#ff3d71'
    for (const r of rects) ctx.fillRect(r.x, r.y, r.w, r.h)
  }
  const blob = await new Promise<Blob | null>((r) => src.toBlob(r, 'image/png'))
  if (!blob) return null
  return new Uint8Array(await blob.arrayBuffer())
}

/** The mask canvas itself (image sized), or null when no viewport is showing. */
export function maskCanvas(): HTMLCanvasElement | null {
  return canvas
}

/** Paint rectangles onto the mask (e.g. found faces). */
export function fillMaskRects(rects: { x: number; y: number; w: number; h: number }[]): void {
  if (!canvas) return
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ff3d71'
  for (const r of rects) ctx.fillRect(r.x, r.y, r.w, r.h)
}

/** Paint a mask PNG (opaque = marked) onto the mask, on top of what is there. */
export async function drawMaskPng(png: Uint8Array): Promise<void> {
  if (!canvas) return
  const bmp = await createImageBitmap(new Blob([png], { type: 'image/png' }))
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  bmp.close()
}
