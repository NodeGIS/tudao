// Turns a picture into an SVG with VTracer (visioncortex, MIT). Before tracing, colours are reduced
// to a fixed palette (or to black and white), so each flat area becomes one clean shape.
// Small pictures are enlarged first: tracing a finer grid gives smoother curves.
import sharp from 'sharp'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { children } from './engine'

export interface VectorOptions {
  mode: 'color' | 'bw'
  /** Colours in the result (color mode), 2–64; 0 picks the number of main colours in the picture. */
  colors: number
  /** 0–100: higher keeps smaller specks. */
  detail: number
  /** 0–100: higher gives rounder curves and fewer corners. */
  smooth: number
  /** Straight segments instead of curves: crisp corners for icons, pixel art and QR codes. */
  straight: boolean
}

export interface VectorResult {
  svg: Buffer
  /** The SVG drawn at the picture's own size, for the canvas. */
  png: Buffer
  width: number
  height: number
  paths: number
  /** Colours used (2 for black and white). */
  colors: number
  /** So many shapes that this is likely a photo, which doesn't suit vectors. */
  photoLike: boolean
}

// Small pictures are enlarged to about this long side before tracing. VTracer bends its curves
// every few traced pixels, so a finer grid gives rounder curves.
const TRACE_LONG = 2400
const MAX_UP = 8
const MAX_TRACE_PIXELS = 6_000_000
// Photos turn into thousands of small shapes; logos and drawings stay far below this.
const PHOTO_PATHS = 1500
const PHOTO_BYTES = 2_000_000
const AUTO_MAX = 24
const AUTO_SHARE = 0.004 // a colour counts as a main colour from 0.4 % of the picture

// Number of main colours: quantize to 32, then count the colours that cover a real share of
// the picture. Thin edge blends between two colours are each too small to count.
async function mainColours(rgba: Buffer, w: number, h: number): Promise<number> {
  const { data, info } = await sharp(await sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).png({ palette: true, colours: 32, dither: 0 }).toBuffer())
    .raw()
    .toBuffer({ resolveWithObject: true })
  const n = new Map<number, number>()
  for (let i = 0; i < data.length; i += info.channels) {
    if (info.channels === 4 && data[i + 3] === 0) continue
    const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]
    n.set(key, (n.get(key) ?? 0) + 1)
  }
  let total = 0
  for (const v of n.values()) total += v
  let main = 0
  for (const v of n.values()) if (v >= total * AUTO_SHARE) main++
  return Math.max(2, Math.min(AUTO_MAX, main))
}

export const vtracerExe = (binDir: string): string => join(binDir, 'vtracer', process.platform === 'win32' ? 'vtracer.exe' : 'vtracer')

// Otsu's threshold: the grey level that best splits the picture into dark and light.
function otsu(grey: Buffer): number {
  const hist = new Array(256).fill(0)
  for (const v of grey) hist[v]++
  const total = grey.length
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * hist[i]
  let sumB = 0
  let wB = 0
  let best = 0
  let at = 128
  for (let t = 0; t < 256; t++) {
    wB += hist[t]
    if (!wB) continue
    const wF = total - wB
    if (!wF) break
    sumB += t * hist[t]
    const mB = sumB / wB
    const mF = (sum - sumB) / wF
    const between = wB * wF * (mB - mF) * (mB - mF)
    if (between > best) {
      best = between
      at = t
    }
  }
  return at
}

function run(exe: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true })
    children.add(p)
    let log = ''
    p.stdout.on('data', (d) => (log += d))
    p.stderr.on('data', (d) => (log += d))
    p.on('error', reject)
    p.on('close', (code) => {
      children.delete(p)
      if (code === 0) resolve()
      else {
        console.error('vtracer failed', code, log.slice(-300))
        reject(new Error('转换矢量图失败，请换一张图或调整参数再试'))
      }
    })
  })
}

export async function vectorize(input: Buffer, opts: VectorOptions, binDir: string, stage: (s: string) => void = () => {}): Promise<VectorResult> {
  const exe = vtracerExe(binDir)
  if (!existsSync(exe)) throw new Error('软件文件不完整，缺少矢量转换组件。请重新解压完整的软件包')
  stage('正在整理颜色')
  const meta = await sharp(input).metadata()
  const W = meta.width!
  const H = meta.height!
  let k = Math.min(MAX_UP, Math.max(1, TRACE_LONG / Math.max(W, H)))
  if (W * H * k * k > MAX_TRACE_PIXELS) k = Math.sqrt(MAX_TRACE_PIXELS / (W * H))
  const tw = Math.max(1, Math.round(W * k))
  const th = Math.max(1, Math.round(H * k))

  // Colours are sorted out at the picture's own size (or the trace size, if that is smaller).
  const sw = Math.min(W, tw)
  const sh = Math.min(H, th)
  let img = sharp(input).ensureAlpha()
  if (sw !== W || sh !== H) img = img.resize(sw, sh, { kernel: 'lanczos3', fit: 'fill' })
  // Light noise removal (JPEG speckle) on pictures big enough not to lose real detail.
  if (Math.min(sw, sh) >= 400) img = img.median(3)
  const { data: rgba } = await img.raw().toBuffer({ resolveWithObject: true })
  // Vectors have hard edges: each pixel is either in or out.
  let transparent = false
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 128) {
      rgba[i] = 0
      transparent = true
    } else rgba[i] = 255
  }
  // Edges are smoothed while enlarging: higher 平滑 rounds them more. In trace pixels.
  const s = opts.smooth / 100
  // Black and white keeps it lighter, so thin lines don't fade away.
  const soft = opts.mode === 'bw' ? 0.6 + 0.8 * s : 1 + 1.4 * s // in source pixels
  const sigma = Math.max(0.6, (tw / sw) * soft)

  let traced: Buffer
  let colours = 2
  if (opts.mode === 'bw') {
    // Black where darker than the split level; transparent counts as background.
    const grey = Buffer.alloc(sw * sh)
    for (let i = 0, j = 0; j < grey.length; i += 4, j++) {
      grey[j] = rgba[i + 3] ? Math.round(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) : 255
    }
    const t = otsu(grey)
    // Enlarge and soften the grey picture, then split it: the split line follows smooth curves.
    const big = await sharp(grey, { raw: { width: sw, height: sh, channels: 1 } }).resize(tw, th, { kernel: 'cubic', fit: 'fill' }).blur(sigma).extractChannel(0).raw().toBuffer()
    for (let j = 0; j < big.length; j++) big[j] = big[j] <= t ? 0 : 255
    traced = await sharp(big, { raw: { width: tw, height: th, channels: 1 } }).png().toBuffer()
  } else {
    colours = opts.colors > 0 ? Math.max(2, Math.min(64, Math.round(opts.colors))) : await mainColours(rgba, sw, sh)
    // Reduce to the palette, then give every pixel of the enlarged picture the colour whose
    // softened, enlarged area is strongest there. Edges come out smooth and no in-between
    // colours appear (blurring the picture itself would add halo bands along edges).
    const q = await sharp(await sharp(rgba, { raw: { width: sw, height: sh, channels: 4 } })
      .png({ palette: true, colours: colours + (transparent ? 1 : 0), dither: 0, effort: 10 })
      .toBuffer())
      .ensureAlpha()
      .raw()
      .toBuffer()
    const palette: number[] = []
    const index = new Map<number, number>()
    const label = new Uint8Array(sw * sh)
    for (let i = 0, j = 0; j < label.length; i += 4, j++) {
      const key = q[i + 3] < 128 ? -1 : (q[i] << 16) | (q[i + 1] << 8) | q[i + 2]
      let c = index.get(key)
      if (c === undefined) {
        c = palette.length
        if (c >= 255) c = 254 // never happens: the palette is at most 65 colours
        else {
          index.set(key, c)
          palette.push(key)
        }
      }
      label[j] = c
    }
    const best = new Uint8Array(tw * th)
    const owner = new Uint8Array(tw * th)
    const mask = Buffer.alloc(sw * sh)
    for (let c = 0; c < palette.length; c++) {
      for (let j = 0; j < mask.length; j++) mask[j] = label[j] === c ? 255 : 0
      const m = await sharp(mask, { raw: { width: sw, height: sh, channels: 1 } }).resize(tw, th, { kernel: 'cubic', fit: 'fill' }).blur(sigma).extractChannel(0).raw().toBuffer()
      for (let j = 0; j < m.length; j++) {
        if (m[j] > best[j] || c === 0) {
          best[j] = m[j]
          owner[j] = c
        }
      }
    }
    const out = Buffer.alloc(tw * th * 4)
    for (let j = 0, i = 0; j < owner.length; j++, i += 4) {
      const key = palette[owner[j]]
      if (key < 0) continue // transparent
      out[i] = key >> 16
      out[i + 1] = (key >> 8) & 255
      out[i + 2] = key & 255
      out[i + 3] = 255
    }
    traced = await sharp(out, { raw: { width: tw, height: th, channels: 4 } }).png().toBuffer()
  }

  const dir = join(tmpdir(), 'pixelforge')
  mkdirSync(dir, { recursive: true })
  const id = randomUUID()
  const inPath = join(dir, `${id}-in.png`)
  const outPath = join(dir, `${id}-out.svg`)
  writeFileSync(inPath, traced)
  // Speck size is in traced pixels, so it follows the picture's size.
  const size = Math.max(tw, th) / 1000
  const rough = (100 - opts.detail) / 100
  const speckle = Math.min(16, Math.max(1, Math.round((1 + rough * rough * 30) * size)))
  const args = [
    '-i', inPath, '-o', outPath,
    '--colormode', opts.mode === 'bw' ? 'bw' : 'color',
    '--mode', opts.straight ? 'polygon' : 'spline',
    '-f', String(speckle),
    '-c', String(Math.round(60 + s * 120)),
    '-l', (6 + s * 4).toFixed(1),
    '-s', '45',
    '--path_precision', '2'
  ]
  if (opts.mode !== 'bw') args.push('--hierarchical', 'stacked', '-p', '8', '-g', '1')
  try {
    stage('正在描绘轮廓')
    await run(exe, args)
    let svg = readFileSync(outPath, 'utf8')
    // Keep the picture's own size; the traced (enlarged) grid becomes the viewBox.
    svg = svg.replace(/<svg([^>]*?)\swidth="\d+"\sheight="\d+"/, `<svg$1 width="${W}" height="${H}" viewBox="0 0 ${tw} ${th}"`)
    const paths = (svg.match(/<path/g) || []).length
    stage('正在生成预览')
    const out = Buffer.from(svg)
    const png = await sharp(out, { limitInputPixels: false }).resize(W, H, { fit: 'fill' }).png({ compressionLevel: 2 }).toBuffer()
    return { svg: out, png, width: W, height: H, paths, photoLike: paths > PHOTO_PATHS || out.length > PHOTO_BYTES, colors: opts.mode === 'bw' ? 2 : colours }
  } finally {
    rmSync(inPath, { force: true })
    rmSync(outPath, { force: true })
  }
}
