// Cut-out looks smoke test: cut out, then make a product shot, a blurred background and a sticker.
// Usage: npm run build && node scripts/e2e-looks.cjs <photo> <outDir>   (PF_EXE=... for the packaged app)
const { _electron: electron } = require('playwright-core')
const path = require('node:path')
const fs = require('node:fs')
const { autoClose, takeError } = require('./dialogs.cjs')

const img = path.resolve(process.argv[2])
const out = path.resolve(process.argv[3] || 'e2e-looks')
fs.mkdirSync(out, { recursive: true })

async function idle(win) {
  await win.waitForSelector('.busy', { state: 'attached', timeout: 3000 }).catch(() => {})
  await win.waitForSelector('.busy', { state: 'detached', timeout: 180000 })
}

;(async () => {
  const app = process.env.PF_EXE
    ? await electron.launch({ executablePath: process.env.PF_EXE, args: [img] })
    : await electron.launch({ args: ['.', img], cwd: path.join(__dirname, '..') })
  const win = await app.firstWindow()
  autoClose(win)
  win.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()))
  await win.setViewportSize({ width: 1440, height: 860 }).catch(() => {})
  await win.waitForSelector('.stage img', { timeout: 30000 })

  await win.click('.tool-tab:has-text("抠图")')
  await win.click('.card:has-text("人像")')
  await win.click('button:has-text("开始抠图")')
  await idle(win)
  await win.screenshot({ path: path.join(out, '0-cutout.png') })
  const looks = ['商品主图', '虚化背景', '贴纸']
  for (let i = 0; i < looks.length; i++) {
    await win.click('.film-item >> nth=1')
    await win.waitForTimeout(200)
    const t = Date.now()
    await win.click(`.look:has-text("${looks[i]}")`)
    await idle(win)
    console.log(`${looks[i]}: ${Date.now() - t} ms`)
    await win.waitForTimeout(400)
    await win.screenshot({ path: path.join(out, `${i + 1}-${looks[i]}.png`) })
  }
  const err = await takeError(win)
  if (err) console.log('ERROR:', err)
  await app.close()
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
