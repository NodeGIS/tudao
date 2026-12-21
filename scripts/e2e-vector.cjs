// Vector tool test: converts a picture to SVG in colour and black-and-white, checks that a settings
// change redraws the same step (instead of adding steps), and exports the SVG. Saves screenshots.
// Usage: npm run build && node scripts/e2e-vector.cjs <picture> <outDir>   (PF_EXE=... for the packaged app)
const { _electron: electron } = require('playwright-core')
const path = require('node:path')
const fs = require('node:fs')
const { autoClose, takeError } = require('./dialogs.cjs')

const img = path.resolve(process.argv[2])
const out = path.resolve(process.argv[3] || 'e2e-vector')
fs.mkdirSync(out, { recursive: true })

async function idle(win) {
  await win.waitForSelector('.busy', { state: 'attached', timeout: 3000 }).catch(() => {})
  await win.waitForSelector('.busy', { state: 'detached', timeout: 120000 })
}

const result = async (win) => ((await win.locator('.size-result').count()) ? (await win.locator('.size-result').innerText()).replace(/\s+/g, ' ') : null)

async function waitChange(win, before) {
  const t = Date.now()
  while ((await result(win)) === before) {
    if (Date.now() - t > 60000) throw new Error('vector redraw timed out')
    await win.waitForTimeout(150)
  }
  await idle(win)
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

  await win.click('.tool-tab:has-text("矢量")')
  await win.click('.segmented button:has-text("彩色")')
  await win.waitForTimeout(200)
  await win.screenshot({ path: path.join(out, '1-panel.png') })

  let t = Date.now()
  await win.click('button:has-text("转换为矢量图")')
  await idle(win)
  const colour = await result(win)
  console.log(`colour: ${colour} ${Date.now() - t} ms`)
  if (!colour) throw new Error('no vector result')
  const steps = await win.locator('.film-item').count()
  await win.screenshot({ path: path.join(out, '2-colour.png') })

  // Switching to black and white redraws the result in place.
  t = Date.now()
  await win.click('.segmented button:has-text("黑白")')
  await waitChange(win, colour)
  console.log(`bw: ${await result(win)} ${Date.now() - t} ms`)
  const after = await win.locator('.film-item').count()
  if (after !== steps) throw new Error(`redraw added steps: ${steps} -> ${after}`)
  await win.screenshot({ path: path.join(out, '3-bw.png') })

  // Back to colour for the export.
  const bw = await result(win)
  await win.click('.segmented button:has-text("彩色")')
  await waitChange(win, bw)

  const svgPath = path.join(out, 'result.svg')
  fs.rmSync(svgPath, { force: true })
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p })
  }, svgPath)
  await win.click('button:has-text("导出 SVG")')
  await win.waitForTimeout(1500)
  const svg = fs.existsSync(svgPath) ? fs.readFileSync(svgPath, 'utf8') : ''
  if (!/^<\?xml[\s\S]*<svg[^>]*viewBox=/.test(svg) && !/^<svg[^>]*viewBox=/.test(svg)) throw new Error('exported file is not an SVG')
  console.log(`exported ${(svg.length / 1024).toFixed(0)} KB, ${(svg.match(/<path/g) || []).length} paths`)

  const err = await takeError(win)
  if (err) {
    console.log('ERROR:', err)
    process.exitCode = 1
  }
  await app.close()
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
