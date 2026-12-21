// Image worker: full-size pixel work runs here so the window keeps drawing while it happens.
// Called through work.ts.
import { decode } from './canvas'
import { renderEdit } from './edit'
import { composeIdCopy } from './idcopy'
import { renderIdPhoto } from './idphoto'
import { renderLook } from './looks'
import { renderMosaic } from './mosaic'
import { renderWatermark } from './watermark'

/** A small WebP preview as a data URL, longest side `max`. */
async function thumb(data: Uint8Array, max: number): Promise<string> {
  const full = await decode(data)
  const s = Math.min(1, max / Math.max(full.width, full.height))
  const w = Math.max(1, Math.round(full.width * s))
  const h = Math.max(1, Math.round(full.height * s))
  const cv = new OffscreenCanvas(w, h)
  const ctx = cv.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(full, 0, 0, w, h)
  full.close()
  const blob = await cv.convertToBlob({ type: 'image/webp', quality: 0.8 })
  return new FileReaderSync().readAsDataURL(blob)
}

const jobs = {
  edit: renderEdit,
  look: renderLook,
  mosaic: renderMosaic,
  watermark: renderWatermark,
  idphoto: renderIdPhoto,
  idcopy: composeIdCopy,
  thumb
}
export type Jobs = typeof jobs

// The DOM typings don't describe a worker's global scope; this is the part used here.
declare class FileReaderSync {
  readAsDataURL(b: Blob): string
}
const scope = self as unknown as {
  onmessage: (e: MessageEvent<{ id: number; job: keyof Jobs; args: unknown[] }>) => void
  postMessage(msg: unknown, transfer?: Transferable[]): void
}

scope.onmessage = async (e) => {
  const { id, job, args } = e.data
  try {
    const result = await (jobs[job] as (...a: unknown[]) => Promise<unknown>)(...args)
    const data = (result as { data?: Uint8Array } | null)?.data
    scope.postMessage({ id, result }, data instanceof Uint8Array ? [data.buffer] : [])
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) })
  }
}
