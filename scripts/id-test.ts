import { Engine } from '../src/main/engine'
import sharp from 'sharp'
import { readFileSync, writeFileSync } from 'node:fs'
const [dir, out] = process.argv.slice(2)
const e = new Engine('resources/models', 'resources/bin')
for (const n of (process.argv[4] ?? 'p1,p2,p3,p4,p5').split(',')) {
  const t = Date.now()
  try {
    const r = await e.idPhotoPrepare(readFileSync(`${dir}/${n}.jpg`))
    writeFileSync(`${out}/${n}.png`, r.png)
    const f = r.face
    console.log(n, Date.now() - t, 'ms', r.width, r.height, 'faces', r.faces, 'angle', r.angle.toFixed(2), 'crown', r.crown, 'chin', Math.round(r.chin), 'short', r.shortBottom, 'guess', r.crownGuessed, 'ratio', ((((f.eyeL[1]+f.eyeR[1])/2)-r.crown)/(r.chin-(f.eyeL[1]+f.eyeR[1])/2)).toFixed(2))
    const svg = `<svg width="${r.width}" height="${r.height}" xmlns="http://www.w3.org/2000/svg"><rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" fill="none" stroke="lime" stroke-width="3"/>
      <line x1="0" x2="${r.width}" y1="${r.crown}" y2="${r.crown}" stroke="red" stroke-width="3"/><line x1="0" x2="${r.width}" y1="${r.chin}" y2="${r.chin}" stroke="red" stroke-width="3"/>
      ${[f.eyeL, f.eyeR, f.nose, f.mouthL, f.mouthR].map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="5" fill="yellow"/>`).join('')}</svg>`
    await sharp(r.png).flatten({ background: '#438edb' }).composite([{ input: Buffer.from(svg) }]).jpeg().toFile(`${out}/${n}-prep.jpg`)
  } catch (err) {
    console.log(n, 'ERR', (err as Error).message)
  }
}
