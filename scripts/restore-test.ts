// Scratch test: age a portrait (yellow, faded, grain, scratches, dust), then repair it.
// node scripts/_restore.mjs <img> <outDir> [already-old.jpg]
import sharp from 'sharp'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Engine } from '../src/main/engine'

const [img, out, real] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const eng = new Engine(resolve('resources/models'), resolve('resources/bin'))

async function age(file: string): Promise<Buffer> {
  const base = sharp(file).resize(700, 900, { fit: 'inside' })
  const { data, info } = await base.removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const W = info.width
  const H = info.height
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (let i = 0; i < W * H; i++) {
    const g = data[i * 3] * 0.3 + data[i * 3 + 1] * 0.59 + data[i * 3 + 2] * 0.11
    const f = 70 + g * 0.6 + (rnd() - 0.5) * 22
    data[i * 3] = Math.min(255, f * 1.08 + 12)
    data[i * 3 + 1] = Math.min(255, f * 0.95 + 8)
    data[i * 3 + 2] = Math.min(255, f * 0.72)
  }
  let paths = ''
  for (let k = 0; k < 9; k++) {
    let x = rnd() * W
    let y = rnd() * H
    let d = `M${x.toFixed(1)},${y.toFixed(1)}`
    for (let s = 0; s < 6; s++) {
      x += (rnd() - 0.5) * 160
      y += (rnd() - 0.3) * 160
      d += ` L${x.toFixed(1)},${y.toFixed(1)}`
    }
    paths += `<path d="${d}" stroke="rgb(245,240,225)" stroke-width="${(1 + rnd() * 2).toFixed(1)}" fill="none" opacity="0.9"/>`
  }
  for (let k = 0; k < 40; k++) paths += `<circle cx="${(rnd() * W).toFixed(0)}" cy="${(rnd() * H).toFixed(0)}" r="${(1 + rnd() * 2.5).toFixed(1)}" fill="${rnd() > 0.5 ? '#f4efe0' : '#2a2418'}"/>`
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${paths}</svg>`)
  return sharp(data, { raw: { width: W, height: H, channels: 3 } }).composite([{ input: svg }]).jpeg({ quality: 80 }).toBuffer()
}

const old = real ? readFileSync(real) : await age(img)
const oldPng = await sharp(old).png().toBuffer()
writeFileSync(join(out, 'old.png'), oldPng)
let t = Date.now()
const sc = await eng.findScratches(oldPng)
console.log(`scratches: ${sc.count} px, ${Date.now() - t} ms`)
writeFileSync(join(out, 'mask.png'), sc.png)
t = Date.now()
const r = await eng.restorePhoto(oldPng, sc.png, { color: true, face: true, faceStrength: 0.8, scale: 2 }, (p) => process.stdout.write(`\r${p.toFixed(0)}%  `))
console.log(`\nrestore: faces ${r.faces}, ${Date.now() - t} ms`)
writeFileSync(join(out, 'fixed.png'), r.png)
const meta = await sharp(oldPng).metadata()
const a = await sharp(oldPng).resize(meta.width! * 2, meta.height! * 2, { kernel: 'nearest' }).composite([{ input: await sharp(sc.png).resize(meta.width! * 2, meta.height! * 2, { kernel: 'nearest' }).ensureAlpha(0.6).png().toBuffer(), blend: 'over' }]).png().toBuffer()
const b = await sharp(oldPng).resize(meta.width! * 2, meta.height! * 2).png().toBuffer()
await sharp({ create: { width: meta.width! * 6, height: meta.height! * 2, channels: 3, background: '#fff' } })
  .composite([
    { input: b, left: 0, top: 0 },
    { input: a, left: meta.width! * 2, top: 0 },
    { input: r.png, left: meta.width! * 4, top: 0 }
  ])
  .png()
  .toBuffer()
  .then((b) => sharp(b).resize(1500).toFile(join(out, 'cmp.png')))
