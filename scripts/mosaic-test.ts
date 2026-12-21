// Scratch test: pixelate a face, then try to find and rebuild it.  node scripts/_mosaic.mjs <img> <out>
import sharp from 'sharp'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Engine } from '../src/main/engine'

const [img, out] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const eng = new Engine(resolve('resources/models'), resolve('resources/bin'))
const input = await sharp(img).resize(1200, 1200, { fit: 'inside' }).png().toBuffer()
const faces = await eng.detectFaces(input)
console.log('faces', faces.length, faces[0])
const f = faces[0]
const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
const W = info.width
for (const s of [8, 16]) {
  const px = Buffer.from(data)
  const x0 = Math.floor(f.x / s) * s, y0 = Math.floor(f.y / s) * s
  for (let by = y0; by < f.y + f.h; by += s)
    for (let bx = x0; bx < f.x + f.w; bx += s) {
      const acc = [0, 0, 0]; let n = 0
      for (let y = by; y < by + s; y++) for (let x = bx; x < bx + s; x++) { const k = (y * W + x) * 4; acc[0] += data[k]; acc[1] += data[k + 1]; acc[2] += data[k + 2]; n++ }
      for (let y = by; y < by + s; y++) for (let x = bx; x < bx + s; x++) { const k = (y * W + x) * 4; px[k] = acc[0] / n; px[k + 1] = acc[1] / n; px[k + 2] = acc[2] / n }
    }
  // JPEG round-trip, like a mosaic picture found online.
  const mos = await sharp(px, { raw: { width: W, height: info.height, channels: 4 } }).jpeg({ quality: 85 }).toBuffer()
  const mosPng = await sharp(mos).png().toBuffer()
  writeFileSync(join(out, `mos${s}.png`), mosPng)
  const t = Date.now()
  const r = await eng.demosaic(mosPng, null)
  console.log(`s=${s}: block ${r.block}, faces ${r.faces}, ${Date.now() - t} ms`)
  writeFileSync(join(out, `fix${s}.png`), r.png)
  const crop = { left: Math.max(0, x0 - 40), top: Math.max(0, y0 - 40), width: Math.round(Math.min(W - x0 + 40, f.w + 120)), height: Math.round(Math.min(info.height - y0 + 40, f.h + 120)) }
  const tiles = await Promise.all([input, mosPng, r.png].map((b) => sharp(b).extract(crop).png().toBuffer()))
  await sharp({ create: { width: crop.width * 3, height: crop.height, channels: 3, background: '#fff' } })
    .composite(tiles.map((t, i) => ({ input: t, left: i * crop.width, top: 0 }))).png().toFile(join(out, `cmp${s}.png`))
}
