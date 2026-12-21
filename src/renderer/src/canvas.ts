// Off-screen canvases, usable both in the window and in the image worker (see worker.ts).
import type { ImageResult } from '../../preload'

/** The 2D context type the drawing code is written against; an off-screen one behaves the same. */
export type Ctx = CanvasRenderingContext2D

// Kept in main memory (willReadFrequently): a GPU canvas here competes with the window for the
// graphics card, and reading its pixels back stalls the window's frames.
export function canvas(w: number, h: number, opts?: CanvasRenderingContext2DSettings): [OffscreenCanvas, Ctx] {
  const cv = new OffscreenCanvas(w, h)
  const ctx = cv.getContext('2d', { willReadFrequently: true, ...opts }) as unknown as Ctx | null
  if (!ctx) throw new Error('图片太大，无法处理')
  return [cv, ctx]
}

export async function encodePng(cv: OffscreenCanvas): Promise<ImageResult> {
  const blob = await cv.convertToBlob({ type: 'image/png' }).catch(() => null)
  if (!blob) throw new Error('生成图片失败，图片可能太大')
  return { data: new Uint8Array(await blob.arrayBuffer()), width: cv.width, height: cv.height }
}

/** Image file bytes (PNG, JPG …) to a bitmap. */
export function decode(data: Uint8Array, opts?: ImageBitmapOptions): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([data as BlobPart]), opts)
}
