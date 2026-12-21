// Mosaic smoke test: pixelate the faces of a portrait, then rebuild them with AI. Saves screenshots.
// Usage: npm run build && node scripts/e2e-mosaic.cjs <portrait> <outDir>   (PF_EXE=... for the packaged app)
const { _electron: electron } = require('playwright-core')
const path = require('node:path')
const fs = require('node:fs')
const { autoClose, takeError } = require('./dialogs.cjs')

const img = path.resolve(process.argv[2])
const out = path.resolve(process.argv[3] || 'e2e-mosaic')
fs.mkdirSync(out, { recursive: true })

async function idle(win) {
  await win.waitForSelector('.busy', { state: 'attached', timeout: 3000 }).catch(() => {})
  await win.waitForSelector('.busy', { state: 'detached', timeout: 180000 })
}

async function savePicture(win, file) {
  const url = await win.evaluate(() => {
    const img = document.querySelector('.stage img.shot')
    const cv = document.createElement('canvas')
    cv.width = img.naturalWidth
    cv.height = img.naturalHeight
    cv.getContext('2d').drawImage(img, 0, 0)
    return cv.toDataURL('image/png')
  })
  fs.writeFileSync(path.join(out, file), Buffer.from(url.split(',')[1], 'base64'))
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

  await win.click('.tool-tab:has-text("马赛克")')
  await win.click('button:has-text("框选人脸")')
  await idle(win)
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(out, '1-faces-selected.png') })

  await win.click('button:has-text("打上马赛克")')
  await idle(win)
  await win.waitForTimeout(400)
  await win.screenshot({ path: path.join(out, '2-mosaic.png') })
  await savePicture(win, 'mosaic.png')

  await win.click('.segmented button:has-text("去马赛克")')
  await win.waitForTimeout(200)
  await win.screenshot({ path: path.join(out, '3-remove-panel.png') })
  const t = Date.now()
  await win.click('button:has-text("还原马赛克")')
  await idle(win)
  console.log(`restore: ${Date.now() - t} ms`)
  await win.waitForTimeout(400)
  await win.screenshot({ path: path.join(out, '4-restored.png') })
  await savePicture(win, 'restored.png')

  const err = await takeError(win)
  if (err) console.log('ERROR:', err)
  await app.close()
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
