// Draws the app icon (图刀: a cleaver chopping into a picture) and writes:
//   resources/icon.png  window / taskbar icon at runtime
//   build/icon.ico      exe icon (16–256 px, PNG-compressed entries)
import sharp from 'sharp'
import { mkdirSync, writeFileSync } from 'node:fs'

// The same drawing (without the tile) is the in-app logo in App.tsx.
const svg = (size) => {
  const small = size <= 24
  const stroke = small ? 2.1 : size <= 48 ? 1.8 : 1.6
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2d2e33"/><stop offset="1" stop-color="#18191c"/></linearGradient></defs>
  <rect x="0.5" y="0.5" width="23" height="23" rx="5.2" fill="url(#g)"/>
  <rect x="0.5" y="0.5" width="23" height="23" rx="5.2" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="0.6"/>
  <rect x="2.6" y="8.6" width="12.4" height="12.4" rx="1.7" fill="none" stroke="#ebe9e4" stroke-width="${stroke}"/>
  ${small ? '' : '<path d="M4.9 18.9 8.3 15 10.6 17.3 12 15.9 13.6 18.9Z" fill="#ebe9e4" fill-opacity="0.8"/>'}
  <g transform="translate(6.6 9.6) rotate(-33)" stroke="#1b1c1f" stroke-width="0.9" stroke-linejoin="round" paint-order="stroke">
    <path d="M0 0H10.4V5.5Q5.2 7.1 0.2 6.6Z" fill="#f2c230"/>
    <rect x="10.4" y="0.5" width="5.8" height="2.9" rx="1.3" fill="#c9c7c0"/>
    ${small ? '' : '<circle cx="8.6" cy="1.7" r="0.75" fill="#1b1c1f" stroke="none"/><path d="M0.4 5.6Q5.2 6.1 10.2 4.6" fill="none" stroke="#fff3c4" stroke-width="0.45" stroke-opacity="0.9"/>'}
  </g>
</svg>`)
}

const sizes = [16, 24, 32, 48, 64, 128, 256]
const pngs = await Promise.all(sizes.map((s) => sharp(svg(s)).png().toBuffer()))

mkdirSync('build', { recursive: true })
writeFileSync('resources/icon.png', await sharp(svg(512)).png().toBuffer())

// ICO: header, one directory entry per size, then the PNG data.
const head = Buffer.alloc(6)
head.writeUInt16LE(0, 0)
head.writeUInt16LE(1, 2)
head.writeUInt16LE(sizes.length, 4)
const dir = Buffer.alloc(16 * sizes.length)
let offset = 6 + dir.length
sizes.forEach((s, i) => {
  const o = i * 16
  dir.writeUInt8(s >= 256 ? 0 : s, o)
  dir.writeUInt8(s >= 256 ? 0 : s, o + 1)
  dir.writeUInt16LE(1, o + 4) // planes
  dir.writeUInt16LE(32, o + 6) // bits per pixel
  dir.writeUInt32LE(pngs[i].length, o + 8)
  dir.writeUInt32LE(offset, o + 12)
  offset += pngs[i].length
})
writeFileSync('build/icon.ico', Buffer.concat([head, dir, ...pngs]))
console.log('icon written:', sizes.join(', '))

// Preview sheet for checking the drawing at each size.
if (process.argv[2]) {
  const big = await Promise.all(pngs.map((p, i) => sharp(p).resize(sizes[i] * 2, sizes[i] * 2, { kernel: 'nearest' }).png().toBuffer()))
  let x = 10
  const comp = big.map((b, i) => {
    const r = { input: b, left: x, top: 10 }
    x += sizes[i] * 2 + 16
    return r
  })
  await sharp({ create: { width: x, height: 532, channels: 4, background: '#e8e6e1' } }).composite(comp).png().toFile(process.argv[2])
}
