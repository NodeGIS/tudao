// ID copy smoke test: put a card photo on both sides of an A4 copy. Saves screenshots.
// Usage: npm run build && node scripts/e2e-idcopy.cjs <card-photo> <outDir>   (PF_EXE=... for the packaged app)
const { _electron: electron } = require('playwright-core')
const path = require('node:path')
const fs = require('node:fs')
const { autoClose, takeError } = require('./dialogs.cjs')

const img = path.resolve(process.argv[2])
const out = path.resolve(process.argv[3] || 'e2e-idcopy')
fs.mkdirSync(out, { recursive: true })

async function idle(win) {
  await win.waitForSelector('.busy', { state: 'attached', timeout: 3000 }).catch(() => {})
  await win.waitForSelector('.busy', { state: 'detached', timeout: 120000 })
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

  await win.click('.tool-tab:has-text("扫描")')
  await idle(win)
  await win.click('.segmented button:has-text("证件复印")')
  await win.click('button:has-text("用当前图片") >> nth=0')
  await win.click('button:has-text("用当前图片") >> nth=0')
  await win.fill('input.wm-text', '仅供测试使用')
  await win.screenshot({ path: path.join(out, '1-panel.png') })
  await win.click('button:has-text("生成复印件")')
  await idle(win)
  await win.waitForTimeout(500)
  await win.screenshot({ path: path.join(out, '2-copy.png') })
  const url = await win.evaluate(() => {
    const img = document.querySelector('.stage img.shot')
    const cv = document.createElement('canvas')
    cv.width = img.naturalWidth
    cv.height = img.naturalHeight
    cv.getContext('2d').drawImage(img, 0, 0)
    return cv.toDataURL('image/png')
  })
  fs.writeFileSync(path.join(out, 'copy.png'), Buffer.from(url.split(',')[1], 'base64'))
  const err = await takeError(win)
  if (err) console.log('ERROR:', err)
  await app.close()
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
