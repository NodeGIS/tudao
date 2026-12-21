// ID photo smoke test: opens a portrait, makes a single photo and a print sheet, saves screenshots.
// Usage: npm run build && node scripts/e2e-id.cjs <portrait> <outDir>   (PF_EXE=... for the packaged app)
const { _electron: electron } = require('playwright-core')
const path = require('node:path')
const fs = require('node:fs')
const { autoClose, takeError } = require('./dialogs.cjs')

const img = path.resolve(process.argv[2])
const out = path.resolve(process.argv[3] || 'e2e-id')
fs.mkdirSync(out, { recursive: true })

;(async () => {
  const app = process.env.PF_EXE
    ? await electron.launch({ executablePath: process.env.PF_EXE, args: [img] })
    : await electron.launch({ args: ['.', img], cwd: path.join(__dirname, '..') })
  const win = await app.firstWindow()
  autoClose(win)
  win.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()))
  await win.setViewportSize({ width: 1440, height: 860 }).catch(() => {})
  await win.waitForSelector('.stage img', { timeout: 30000 })

  let t = Date.now()
  await win.click('.tool-tab:has-text("证件照")')
  await win.waitForSelector('.stage canvas.id-preview', { timeout: 120000 })
  console.log(`prepare: ${Date.now() - t} ms, status: ${await win.locator('.scan-status').innerText()}`)
  await win.waitForTimeout(400)
  await win.screenshot({ path: path.join(out, '1-id-blue.png') })

  await win.click('.swatch[title="白色"]')
  await win.click('.id-preset:has-text("二寸")')
  await win.waitForTimeout(400)
  await win.screenshot({ path: path.join(out, '2-id-white-2in.png') })

  await win.click('.swatch[title="红色"]')
  await win.click('.id-preset:has-text("一寸")')
  await win.click('.segmented button:has-text("6 寸排版")')
  await win.waitForTimeout(400)
  await win.screenshot({ path: path.join(out, '3-id-sheet.png') })

  t = Date.now()
  await win.click('button:has-text("生成证件照")')
  await win.waitForSelector('.id-done', { timeout: 30000 })
  console.log(`generate: ${Date.now() - t} ms, ${await win.locator('.id-done').innerText()}`)
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(out, '4-id-made.png') })

  // Save the made picture next to the screenshots, to check the pixels.
  const url = await win.evaluate(() => {
    const img = document.querySelector('.stage img.shot')
    const cv = document.createElement('canvas')
    cv.width = img.naturalWidth
    cv.height = img.naturalHeight
    cv.getContext('2d').drawImage(img, 0, 0)
    return cv.toDataURL('image/png')
  })
  fs.writeFileSync(path.join(out, 'made.png'), Buffer.from(url.split(',')[1], 'base64'))

  await win.click('button:has-text("返回调整")')
  await win.click('.segmented button:has-text("单张")')
  await win.click('.swatch[title="蓝色"]')
  await win.waitForSelector('.stage canvas.id-preview')
  console.log('back to adjust: ok')

  const err = await takeError(win)
  if (err) console.log('ERROR:', err)
  await app.close()
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
