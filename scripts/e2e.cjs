// End-to-end smoke test: launches the built app, runs every tool, saves screenshots.
// Usage: npm run build && node scripts/e2e.cjs <image> <outDir>
const { _electron: electron } = require('playwright-core')
const path = require('node:path')
const fs = require('node:fs')
const { autoClose, takeError } = require('./dialogs.cjs')

const img = path.resolve(process.argv[2])
const out = path.resolve(process.argv[3] || 'e2e-out')
fs.mkdirSync(out, { recursive: true })

async function waitIdle(win, label) {
  const t = Date.now()
  await win.waitForSelector('.busy', { state: 'attached', timeout: 5000 }).catch(() => {})
  await win.waitForSelector('.busy', { state: 'detached', timeout: 180000 })
  const ms = Date.now() - t
  const err = await takeError(win)
  console.log(`${label}: ${ms} ms${err ? ' ERROR: ' + err : ''}`)
}

;(async () => {
  // Welcome screen (no image argument)
  {
    const a = process.env.PF_EXE
      ? await electron.launch({ executablePath: process.env.PF_EXE })
      : await electron.launch({ args: ['.'], cwd: path.join(__dirname, '..') })
    const w = await a.firstWindow()
    await w.setViewportSize({ width: 1440, height: 860 }).catch(() => {})
    await w.waitForSelector('.welcome', { timeout: 30000 })
    await w.waitForTimeout(600)
    await w.screenshot({ path: path.join(out, '0-welcome.png') })
    // Smallest window the app allows.
    const min = await a.evaluate(({ BrowserWindow }) => {
      const bw = BrowserWindow.getAllWindows()[0]
      bw.setSize(1, 1)
      return bw.getContentSize()
    })
    console.log(`min window: ${min.join(' × ')}`)
    await w.waitForTimeout(500)
    await w.screenshot({ path: path.join(out, '0b-welcome-min.png') })
    // Close the card, then bring it back from the empty canvas, then close with Esc.
    await w.click('.sheet-x')
    await w.waitForSelector('.empty-canvas')
    await w.screenshot({ path: path.join(out, '0c-welcome-closed.png') })
    await w.click('.empty-canvas .link')
    await w.waitForSelector('.welcome')
    await w.keyboard.press('Escape')
    await w.waitForSelector('.welcome', { state: 'detached' })
    console.log('welcome card: closes and reopens')
    await a.close()
  }

  // Set PF_EXE to test a packaged build instead of the dev build.
  const app = process.env.PF_EXE
    ? await electron.launch({ executablePath: process.env.PF_EXE, args: [img] })
    : await electron.launch({ args: ['.', img], cwd: path.join(__dirname, '..') })
  const win = await app.firstWindow()
  autoClose(win)
  win.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()))
  await win.setViewportSize({ width: 1440, height: 860 }).catch(() => {})
  await win.waitForSelector('.stage img', { timeout: 30000 })
  await win.waitForTimeout(500)
  await win.screenshot({ path: path.join(out, '1-opened.png') })

  // Edit (the default tool): turn right, straighten a little, crop 1:1, brighten, apply.
  {
    const slide = async (label, f) => {
      const el = win.locator(`input[aria-label="${label}"]`)
      await el.scrollIntoViewIfNeeded()
      const b = await el.boundingBox()
      await win.mouse.click(b.x + b.width * f, b.y + b.height / 2)
    }
    await win.click('.icon-row button:has-text("向右转")')
    await slide('拉直', 0.6)
    await win.click('.chip:has-text("1:1")')
    await slide('亮度', 0.65)
    await slide('饱和度', 0.7)
    await slide('色温', 0.75)
    await win.waitForTimeout(400)
    await win.screenshot({ path: path.join(out, '1b-edit-preview.png') })
    const n = await win.locator('.film-item').count()
    const t = Date.now()
    await win.click('button:has-text("应用编辑")')
    while ((await win.locator('.film-item').count()) === n) {
      if (Date.now() - t > 60000) throw new Error('edit timed out')
      await win.waitForTimeout(50)
    }
    await win.waitForTimeout(300)
    const size = await win.locator('.readout-row .num').first().innerText()
    console.log(`edit apply: ${Date.now() - t} ms, ${size}`)
    await win.screenshot({ path: path.join(out, '1c-edited.png') })
    await win.keyboard.press('Control+z')
  }

  // Narrow window: tool tabs drop their labels and show icons only.
  {
    // Resize the real window to its minimum width (viewport emulation doesn't relayout here).
    const prev = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      const b = w.getBounds()
      w.setSize(1, 1)
      return b
    })
    await win.waitForTimeout(500)
    const compact = await win.locator('nav.tool-tabs.compact').count()
    console.log(`narrow title bar: ${compact ? 'icons only' : 'labels'}`)
    await win.screenshot({ path: path.join(out, '1d-narrow.png') })
    await app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].setBounds(b), prev)
    await win.setViewportSize({ width: 1440, height: 860 }).catch(() => {})
    await win.waitForTimeout(400)
  }

  // Scan: page edges are found on their own; nudge one corner, then process.
  {
    const t0 = Date.now()
    await win.click('.tool-tab:has-text("扫描")')
    await win.waitForSelector('.scan-corner', { timeout: 30000 })
    const status = await win.locator('.scan-status').innerText()
    console.log(`scan detect: ${Date.now() - t0} ms, ${status}`)
    await win.waitForTimeout(300)
    await win.screenshot({ path: path.join(out, '1e-scan-detect.png') })
    const c = await win.locator('.scan-corner').first().boundingBox()
    await win.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
    await win.mouse.down()
    await win.mouse.move(c.x + c.width / 2 + 15, c.y + c.height / 2 + 10, { steps: 4 })
    await win.mouse.up()
    console.log(`scan after drag: ${await win.locator('.scan-status').innerText()}`)
    // Undo above left a redo step, which the new result replaces: wait for its label instead of a count.
    const t = Date.now()
    await win.click('button:has-text("开始处理")')
    while (!(await win.$$eval('.film-label', (els) => els.some((e) => e.textContent.includes('扫描'))))) {
      if (Date.now() - t > 60000) throw new Error('scan timed out')
      await win.waitForTimeout(50)
    }
    await waitIdle(win, 'scan')
    await win.waitForTimeout(300)
    console.log(`scan: ${Date.now() - t} ms, ${await win.locator('.readout-row .num').first().innerText()}`)
    await win.screenshot({ path: path.join(out, '1f-scanned.png') })
    await win.keyboard.press('Control+z')
  }

  // Cutout (fast model, then white background is left default transparent)
  await win.click('.tool-tab:has-text("抠图")')
  await win.click('.card:has-text("快速")')
  await win.click('button:has-text("开始抠图")')
  await waitIdle(win, 'cutout')
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(out, '2-cutout.png') })

  // Click-to-refine: left-click adds the object under the cursor, right-click removes one.
  // Points are given as fractions of the image.
  const at = async (fx, fy) => {
    const b = await win.locator('.stage').boundingBox()
    return { x: b.x + b.width * fx, y: b.y + b.height * fy }
  }
  const refineAt = async (fx, fy, button, n, label) => {
    const p = await at(fx, fy)
    const t = Date.now()
    await win.mouse.click(p.x, p.y, { button })
    // The page's CSP blocks waitForFunction, so poll from here.
    while ((await win.locator('.refine-pt').count()) !== n) {
      if (Date.now() - t > 60000) throw new Error(label + ' timed out')
      await win.waitForTimeout(50)
    }
    await win.waitForSelector('.busy', { state: 'detached', timeout: 60000 })
    console.log(`${label}: ${Date.now() - t} ms`)
  }
  if (process.env.PF_REFINE) {
    const [kx, ky, dx, dy] = process.env.PF_REFINE.split(',').map(Number)
    await refineAt(kx, ky, 'left', 1, 'refine keep')
    await win.waitForTimeout(300)
    await win.screenshot({ path: path.join(out, '2b-refine-keep.png') })
    await refineAt(dx, dy, 'right', 2, 'refine remove')
    await win.waitForTimeout(300)
    await win.screenshot({ path: path.join(out, '2c-refine-remove.png') })
    await win.keyboard.press('Control+z')
  }

  // Brush refine: right-drag removes a band across the middle, left-drag paints back a band at the top.
  {
    await win.click('.mode:has-text("画笔")')
    const stroke = async (button, fy, label) => {
      const before = await win.locator('.stage img.shot').getAttribute('src')
      const a = await at(0.25, fy)
      const b = await at(0.75, fy)
      const t = Date.now()
      await win.mouse.move(a.x, a.y)
      await win.mouse.down({ button })
      await win.mouse.move(b.x, b.y, { steps: 15 })
      await win.mouse.up({ button })
      while ((await win.locator('.stage img.shot').getAttribute('src')) === before) {
        if (Date.now() - t > 60000) throw new Error(label + ' timed out')
        await win.waitForTimeout(50)
      }
      console.log(`${label}: ${Date.now() - t} ms`)
    }
    await stroke('right', 0.5, 'brush remove')
    await win.waitForTimeout(300)
    await win.screenshot({ path: path.join(out, '2d-brush-remove.png') })
    await stroke('left', 0.12, 'brush keep')
    await win.waitForTimeout(300)
    await win.screenshot({ path: path.join(out, '2e-brush-keep.png') })
    await win.click('.mode:has-text("点选")')
    await win.keyboard.press('Control+z')
  }

  // Undo back to original, then AI erase: paint a stroke in the middle
  await win.keyboard.press('Control+z')
  await win.click('.tool-tab:has-text("AI 消除")')
  const box = await win.locator('.stage').boundingBox()
  await win.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5)
  await win.mouse.down()
  await win.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.55, { steps: 10 })
  await win.mouse.up()
  await win.screenshot({ path: path.join(out, '3-mask.png') })
  await win.click('button:has-text("消除涂抹区域")')
  await waitIdle(win, 'erase')
  await win.screenshot({ path: path.join(out, '4-erased.png') })

  // Watermark: detect text automatically, then remove the boxes picked by default
  await win.click('.tool-tab:has-text("水印")')
  {
    const t = Date.now()
    await win.click('button:has-text("识别图中的文字和水印")')
    await win.waitForSelector('button:has-text("重新识别文字")', { timeout: 60000 })
    const all = await win.$$('.text-box')
    const on = await win.$$('.text-box.on')
    console.log(`detect text: ${Date.now() - t} ms, ${all.length} boxes, ${on.length} picked`)
    await win.waitForTimeout(200)
    await win.screenshot({ path: path.join(out, '4b-text.png') })
    if (on.length === 0) {
      // Nothing picked by default: fall back to a rectangle in the top-left corner.
      await win.mouse.move(box.x + 10, box.y + 10)
      await win.mouse.down()
      await win.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.12, { steps: 5 })
      await win.mouse.up()
    }
  }
  await win.click('button:has-text("去除水印")')
  await waitIdle(win, 'watermark')
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(out, '4c-watermark.png') })

  // Add a watermark: tiled text, then a single one dragged on the picture
  await win.click('.inspector-tabs button:has-text("加水印")')
  await win.fill('.wm-text', '© 图刀 TuDao')
  await win.click('.segmented button:has-text("铺满")')
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(out, '4d-wm-tile.png') })
  await win.click('.segmented button:has-text("单个")')
  {
    const st = await (await win.$('.stage')).boundingBox()
    await win.mouse.move(st.x + st.width * 0.85, st.y + st.height * 0.92)
    await win.mouse.down()
    await win.mouse.move(st.x + st.width * 0.6, st.y + st.height * 0.6, { steps: 6 })
    await win.mouse.up()
  }
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(out, '4e-wm-single.png') })
  await win.click('button:has-text("添加水印")')
  await waitIdle(win, 'add watermark')
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(out, '4f-wm-added.png') })
  await win.click('.inspector-tabs button:has-text("去水印")')

  // Upscale 2x
  await win.click('.tool-tab:has-text("高清")')
  await win.click('.segmented button:has-text("2×")')
  await win.click('button:has-text("开始放大")')
  await waitIdle(win, 'upscale')
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(out, '5-upscaled.png') })

  // Compare view
  await win.keyboard.press('c')
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(out, '6-compare.png') })

  await win.keyboard.press('c')

  // Size tool: squeeze under 150 KB, then re-run as 2–3 MB (needs padding). Re-runs start from
  // the same source step, so history gains one entry each time.
  await win.click('.tool-tab:has-text("体积")')
  const fit = async (minKB, maxKB, shot) => {
    await win.fill('.kb-field:has-text("不低于") input', minKB)
    await win.fill('.kb-field:has-text("不高于") input', maxKB)
    const t = Date.now()
    const before = (await win.locator('.size-big').count()) ? await win.locator('.size-big').textContent() : null
    await win.click('.inspector-foot .btn.blade')
    while (((await win.locator('.size-big').count()) ? await win.locator('.size-big').textContent() : null) === before) {
      if (Date.now() - t > 60000) throw new Error('size timed out')
      await win.waitForTimeout(50)
    }
    await win.waitForSelector('.busy', { state: 'detached', timeout: 60000 })
    const dl = await win.locator('.size-result dl').innerText()
    console.log(`size ${minKB || '-'}..${maxKB || '-'} KB: ${await win.locator('.size-big').textContent()} (${dl.replace(/\s+/g, ' ')}) ${Date.now() - t} ms`)
    await win.screenshot({ path: path.join(out, shot) })
  }
  await fit('', '150', '8-size-max.png')
  await fit('2048', '3072', '8b-size-min.png')

  await win.click('.tool-tab:has-text("抠图")')
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(out, '7-cutout-panel.png') })

  const hist = await win.$$eval('.film-label', (els) => els.map((e) => e.textContent))
  console.log('history:', hist.join(' → '))
  await app.close()
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
