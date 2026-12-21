// Encodes an image so the file lands inside a size range, keeping as much resolution as possible.
// Order of preference: full size at the best quality that fits → lower quality (down to a floor)
// → smaller size at the floor quality, then quality back up as far as it fits.
// If the best encoding is still smaller than the minimum, the file is padded with a comment block
// (JPEG COM segment / PNG tEXt chunk) that doesn't change any pixel.
import sharp from 'sharp'

export type SizeFormat = 'jpg' | 'png' | 'webp'

export interface FitSizeOptions {
  format: SizeFormat
  /** Bytes; 0 = no lower bound. */
  minBytes: number
  /** Bytes; 0 = no upper bound. */
  maxBytes: number
  /** JPEG has no transparency: transparent pixels are laid on this colour. */
  background?: string
}

export interface FitSizeResult {
  data: Buffer
  ext: SizeFormat
  width: number
  height: number
  /** 1–100; 100 for lossless PNG. */
  quality: number
  /** Output width / input width. */
  scale: number
  /** Bytes of comment padding added to reach the minimum. */
  padded: number
  /** False when the range could not be met (reason in `note`). */
  ok: boolean
  note?: string
}

const Q_MAX = 95 // JPEG/WebP above this grows a lot for no visible gain; only used to reach a minimum.
const Q_FLOOR = 60 // Lowest quality before giving up resolution instead.
const MIN_SIDE = 16

export async function fitSize(input: Buffer, opts: FitSizeOptions, onProgress?: (p: number) => void): Promise<FitSizeResult> {
  const { format, minBytes, maxBytes } = opts
  if (maxBytes && minBytes && minBytes > maxBytes) throw new Error('最小体积不能大于最大体积')
  const meta = await sharp(input).metadata()
  const W = meta.width!
  const H = meta.height!
  // Decode once; every trial encodes from these raw pixels.
  let raw = await sharp(input).ensureAlpha().raw().toBuffer()
  if (format === 'jpg') {
    raw = await sharp(raw, { raw: { width: W, height: H, channels: 4 } })
      .flatten({ background: opts.background ?? '#ffffff' })
      .ensureAlpha()
      .raw()
      .toBuffer()
  }

  let tries = 0
  const scaled = new Map<number, Buffer>()
  const size = (s: number) => ({ w: Math.max(1, Math.round(W * s)), h: Math.max(1, Math.round(H * s)) })
  const pixels = async (s: number): Promise<Buffer> => {
    if (s >= 1) return raw
    let b = scaled.get(s)
    if (!b) {
      const { w, h } = size(s)
      b = await sharp(raw, { raw: { width: W, height: H, channels: 4 } }).resize(w, h, { kernel: 'lanczos3' }).raw().toBuffer()
      scaled.set(s, b)
    }
    return b
  }
  const encode = async (s: number, q: number): Promise<Buffer> => {
    tries++
    onProgress?.(Math.min(95, tries * 6))
    const { w, h } = s >= 1 ? { w: W, h: H } : size(s)
    const img = sharp(await pixels(s), { raw: { width: w, height: h, channels: 4 } })
    if (format === 'jpg') {
      return img
        .removeAlpha()
        .jpeg({ quality: q, mozjpeg: true, chromaSubsampling: q >= 90 ? '4:4:4' : '4:2:0' })
        .toBuffer()
    }
    if (format === 'webp') return img.webp({ quality: q, alphaQuality: 100, effort: 4, smartSubsample: true }).toBuffer()
    // PNG: 100 = lossless; below that, a 256-colour palette with the given quality.
    if (q >= 100) return img.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer()
    return img.png({ palette: true, quality: q, colours: 256, effort: 8, compressionLevel: 9 }).toBuffer()
  }
  const fits = (b: Buffer) => !maxBytes || b.length <= maxBytes

  const qTop = format === 'png' ? 100 : Q_MAX
  const qFloor = format === 'png' ? 30 : Q_FLOOR

  // Highest quality in [lo, hi] that fits at scale s (null if even lo is too big).
  const bestQuality = async (s: number, lo: number, hi: number): Promise<{ q: number; b: Buffer } | null> => {
    const top = await encode(s, hi)
    if (fits(top)) return { q: hi, b: top }
    // PNG jumps from lossless straight to palette mode.
    if (format === 'png' && hi === 100) hi = 99
    let best: { q: number; b: Buffer } | null = null
    const low = await encode(s, lo)
    if (!fits(low)) return null
    best = { q: lo, b: low }
    while (hi - lo > 2) {
      const mid = Math.round((lo + hi) / 2)
      const b = await encode(s, mid)
      if (fits(b)) {
        best = { q: mid, b }
        lo = mid
      } else hi = mid
    }
    return best
  }

  let scale = 1
  let pick = await bestQuality(1, qFloor, qTop)
  if (!pick) {
    // Too big even at the floor quality: find the largest size that fits, then raise quality there.
    let lo = 0
    let hi = 1
    let found: number | null = null
    for (let i = 0; i < 9; i++) {
      const mid = (lo + hi) / 2
      const { w, h } = size(mid)
      if (Math.min(w, h) < MIN_SIDE) {
        lo = mid
        continue
      }
      if (fits(await encode(mid, qFloor))) {
        found = mid
        lo = mid
      } else hi = mid
    }
    if (found == null) {
      const b = await encode(Math.max(MIN_SIDE / Math.min(W, H), 0.01), qFloor)
      const { w, h } = size(Math.max(MIN_SIDE / Math.min(W, H), 0.01))
      return { data: b, ext: format, width: w, height: h, quality: qFloor, scale: w / W, padded: 0, ok: false, note: '目标体积太小，压到最小尺寸也放不下' }
    }
    // Round to a whole pixel width so the reported size matches the file.
    scale = Math.round(W * found) / W
    pick = (await bestQuality(scale, qFloor, qTop))!
  }

  let { q, b } = pick
  // Below the minimum: spend quality first (up to 100), then pad.
  if (minBytes && b.length < minBytes && q < 100) {
    for (const tq of [97, 100]) {
      if (tq <= q) continue
      const t = await encode(scale, tq)
      if (!fits(t)) break
      q = tq
      b = t
      if (b.length >= minBytes) break
    }
  }
  let padded = 0
  let ok = fits(b)
  let note: string | undefined
  if (minBytes && b.length < minBytes) {
    if (format === 'webp') {
      ok = false
      note = 'WebP 最高画质也达不到最小体积，可以换成 JPG 或 PNG'
    } else {
      // Aim a little above the minimum so rounding by upload sites doesn't push it under.
      const target = maxBytes ? Math.min(maxBytes, Math.ceil(minBytes * 1.01)) : Math.ceil(minBytes * 1.01)
      const out = format === 'jpg' ? padJpeg(b, target) : padPng(b, target)
      padded = out.length - b.length
      b = out
    }
  }
  onProgress?.(100)
  const { w, h } = scale >= 1 ? { w: W, h: H } : size(scale)
  return { data: b, ext: format, width: w, height: h, quality: q, scale: w / W, padded, ok, note }
}

// Insert COM segments right after SOI until the file reaches `target` bytes.
export function padJpeg(jpg: Buffer, target: number): Buffer {
  let need = target - jpg.length
  const parts: Buffer[] = [jpg.subarray(0, 2)]
  while (need > 0) {
    // Segment = FF FE + 2-byte length (counts itself) + payload, at most 65535.
    const payload = Math.max(1, Math.min(65533, need - 4))
    const seg = Buffer.alloc(4 + payload, 0x20)
    seg[0] = 0xff
    seg[1] = 0xfe
    seg.writeUInt16BE(payload + 2, 2)
    parts.push(seg)
    need -= seg.length
  }
  parts.push(jpg.subarray(2))
  return Buffer.concat(parts)
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

// Insert a tEXt chunk before IEND so the file reaches `target` bytes.
export function padPng(png: Buffer, target: number): Buffer {
  const iend = png.length - 12
  const keyword = Buffer.from('Comment\0', 'latin1')
  // Chunk = length(4) + type(4) + data + crc(4).
  const dataLen = Math.max(keyword.length, target - png.length - 12)
  const data = Buffer.alloc(dataLen, 0x20)
  keyword.copy(data, 0)
  const chunk = Buffer.alloc(12 + dataLen)
  chunk.writeUInt32BE(dataLen, 0)
  chunk.write('tEXt', 4, 'latin1')
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + dataLen)), 8 + dataLen)
  return Buffer.concat([png.subarray(0, iend), chunk, png.subarray(iend)])
}
