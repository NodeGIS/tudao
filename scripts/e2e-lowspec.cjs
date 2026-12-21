// Low-spec behaviour: warning badge, shrinking big pictures, cancel, the "not supported" screen.
// Usage: npm run build && node scripts/e2e-lowspec.cjs <photo> <outDir>   (PF_EXE=... for the packaged app)
const { _electron: electron } = require('playwright-core')
const path = require('node:path')
const fs = require('node:fs')
const { autoClose, takeError } = require('./dialogs.cjs')
const sharp = require('sharp')

const img = path.resolve(process.argv[2])
const out = path.resolve(process.argv[3] || 'e2e-lowspec')
fs.mkdirSync(out, { recursive: true })

const launch = (tier, file) => {
  const env = { ...process.env, TUDAO_TIER: tier }
  return process.env.PF_EXE
    ? electron.launch({ executablePath: process.env.PF_EXE, args: [file], env })
    : electron.launch({ args: ['.', file], cwd: path.join(__dirname, '..'), env })
}

async function idle(win) {
  await win.waitForSelector('.busy', { state: 'attached', timeout: 3000 }).catch(() => {})
  await win.waitForSelector('.busy', { state: 'detached', timeout: 300000 })
}

/** Waits for a popup, returns its kind and text, and closes it with its main button. */
async function popup(win) {
  const d = await win.waitForSelector('.dialog-scrim .dialog', { timeout: 15000 })
  const kind = (await d.getAttribute('class')).includes('warn') ? '警告' : '提示'
  const text = (await d.innerText()).replace(/\s+/g, ' ').trim()
  await win.click('.dialog-actions .btn.blade')
  await d.waitForElementState('hidden')
  return `[${kind}] ${text}`
}

;(async () => {
  // A 30-megapixel picture: over the low-spec limit (24 MP).
  const big = path.join(out, 'big.jpg')
  await sharp(img).resize(6400, 4700, { fit: 'fill' }).jpeg({ quality: 90 }).toFile(big)

  let app = await launch('low', big)
  let win = await app.firstWindow()
  win.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()))
  await win.setViewportSize({ width: 1440, height: 860 }).catch(() => {})
  await win.waitForSelector('.stage img', { timeout: 60000 })
  await win.waitForSelector('.lite-badge', { timeout: 10000 })
  await win.waitForSelector('.dialog-scrim .dialog')
  await win.waitForTimeout(400)
  await win.screenshot({ path: path.join(out, '1-low-popup.png') })
  console.log('popup:', await popup(win))
  console.log('popup:', await popup(win))
  await win.screenshot({ path: path.join(out, '1b-low-opened.png') })
  const size = await win.evaluate(() => {
    const i = document.querySelector('.stage img.shot')
    return [i.naturalWidth, i.naturalHeight]
  })
  console.log('opened at', size.join(' × '), (size[0] * size[1]) / 1e6, 'MP')

  // Upscale 4× is refused before it starts; 2× runs and can be cancelled.
  await win.click('.tool-tab:has-text("高清")')
  await win.click('.segmented button:has-text("4×")')
  await win.click('button:has-text("开始放大")')
  await win.waitForSelector('.dialog-scrim .dialog', { timeout: 5000 })
  await win.waitForTimeout(400)
  await win.screenshot({ path: path.join(out, '2-too-big.png') })
  console.log('4x:', await popup(win))
  await win.click('.segmented button:has-text("2×")')
  await win.click('button:has-text("开始放大")')
  console.log('2x of 24 MP:', await popup(win))
  console.log('busy after refusal:', !!(await win.$('.busy')))
  await app.close()

  // A normal photo on the same computer: 2× runs and can be cancelled.
  app = await launch('low', img)
  win = await app.firstWindow()
  await win.setViewportSize({ width: 1440, height: 860 }).catch(() => {})
  await win.waitForSelector('.stage img', { timeout: 60000 })
  console.log('popup:', await popup(win))
  await win.click('.tool-tab:has-text("高清")')
  await win.click('.segmented button:has-text("2×")')
  await win.click('button:has-text("开始放大")')
  await win.waitForSelector('.busy button:has-text("取消")', { timeout: 10000 })
  await win.waitForTimeout(1500)
  await win.screenshot({ path: path.join(out, '3-busy.png') })
  await win.click('.busy button:has-text("取消")')
  await idle(win)
  await win.waitForTimeout(800)
  console.log('popup after cancel:', (await win.$('.dialog-scrim')) ? 'yes' : 'none')
  const stop = autoClose(win)

  // The engine is back: a cutout still works.
  await win.click('.tool-tab:has-text("抠图")')
  await win.screenshot({ path: path.join(out, '4-cutout-panel.png') })
  const t = Date.now()
  await win.click('.inspector-foot button.blade')
  await idle(win)
  console.log(`cutout after cancel: ${Date.now() - t} ms`)
  const err = await takeError(win)
  if (err) console.log('ERROR:', err)
  await win.screenshot({ path: path.join(out, '5-cutout.png') })
  stop()
  await app.close()

  app = await launch('unsupported', img)
  win = await app.firstWindow()
  await win.setViewportSize({ width: 1440, height: 860 }).catch(() => {})
  await win.waitForSelector('.dialog.warn:has-text("无法正常运行")', { timeout: 30000 })
  await win.waitForTimeout(500)
  await win.screenshot({ path: path.join(out, '6-unsupported.png') })
  await win.click('.dialog-actions button:has-text("仍然试用")')
  await win.waitForSelector('.dialog:has-text("无法正常运行")', { state: 'detached' })
  console.log('unsupported screen ok')
  await app.close()
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
