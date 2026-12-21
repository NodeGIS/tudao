// Screenshots at the smallest window size: welcome card, and an opened image.
// node scripts/min-shot.cjs <image> <outdir>   (PF_EXE=... for a packaged build)
const { _electron: electron } = require('playwright-core')
const path = require('node:path')
const fs = require('node:fs')
const [img, outDir = 'e2e-out'] = process.argv.slice(2)
const out = path.resolve(outDir)
fs.mkdirSync(out, { recursive: true })
const launch = (args) =>
  process.env.PF_EXE
    ? electron.launch({ executablePath: process.env.PF_EXE, args })
    : electron.launch({ args: ['.', ...args], cwd: path.join(__dirname, '..') })
;(async () => {
  for (const [name, args] of [['min-welcome', []], ['min-image', [img]]]) {
    const a = await launch(args)
    const w = await a.firstWindow()
    const size = await a.evaluate(({ BrowserWindow }) => {
      const bw = BrowserWindow.getAllWindows()[0]
      bw.setSize(1, 1)
      return bw.getContentSize()
    })
    await w.waitForSelector(args.length ? '.stage' : '.welcome', { timeout: 30000 })
    await w.waitForTimeout(800)
    await w.screenshot({ path: path.join(out, name + '.png') })
    console.log(name, size.join(' × '))
    await a.close()
  }
})()
