import { Engine } from '../src/main/engine.ts'
import sharp from 'sharp'
import { readFileSync, writeFileSync } from 'node:fs'
const out = process.argv[2]
const e = new Engine('resources/models', 'resources/bin')
const img = await sharp(readFileSync('resources/bin/realesrgan/input2.jpg')).png().toBuffer()
const m = await sharp(img).metadata(); console.log('input', m.width, m.height)
for (const model of ['birefnet','isnet','human'] as const) {
  let t = Date.now(); const r = await e.removeBackground(img, { model, background: null }); console.log(model, Date.now()-t, 'ms (1st)')
  t = Date.now(); await e.removeBackground(img, { model, background: null }); console.log(model, Date.now()-t, 'ms (2nd)')
  writeFileSync(`${out}/cut-${model}.png`, r)
}
// mask: a box in the middle
const mk = await sharp({ create: { width: m.width!, height: m.height!, channels: 4, background: { r:0,g:0,b:0,alpha:0 } } })
  .composite([{ input: { create: { width: 40, height: 30, channels: 4, background: '#ff0000' } }, left: Math.round(m.width!/2)-20, top: Math.round(m.height!/2)-15 }]).png().toBuffer()
let t = Date.now(); const ip = await e.inpaint(img, mk); console.log('inpaint', Date.now()-t, 'ms'); writeFileSync(`${out}/inpaint.png`, ip)
t = Date.now(); const up = await e.upscale(img, { model: 'photo', scale: 4 }, p => {}); console.log('upscale', Date.now()-t, 'ms', (await sharp(up).metadata()).width); writeFileSync(`${out}/up.png`, up)
console.log(e.info())
