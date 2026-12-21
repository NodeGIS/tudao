// Checks that the window never freezes: runs every tool on a big picture and reports, per step,
// the longest gap between screen frames (window) and the longest delay of the main process.
// Over 200 ms counts as a freeze people notice.
// Usage: node scripts/e2e-jank.cjs <photo> <outDir>   (PF_EXE=... for the packaged app)
// JANK_PROFILE=1 also prints the window's busiest functions for each slow step.
const { _electron: electron } = require('playwright-core')
const path = require('node:path')
const fs = require('node:fs')
const sharp = require('sharp')
const { autoClose } = require('./dialogs.cjs')

const img = path.resolve(process.argv[2])
const out = path.resolve(process.argv[3] || 'e2e-jank')
fs.mkdirSync(out, { recursive: true })
const LIMIT = 200

async function idle(win) {
  await win.waitForSelector('.busy', { state: 'attached', timeout: 3000 }).catch(() => {})
  await win.waitForSelector('.busy', { state: 'detached', timeout: 300000 })
}

;(async () => {
  // 24 megapixels: the biggest picture the app keeps at full size on a low-spec computer.
  const big = path.join(out, 'big.jpg')
  await sharp(img).resize(6000, 4000, { fit: 'cover' }).jpeg({ quality: 92 }).toFile(big)
  // A second, different big picture, opened once the app is running.
  const big2 = path.join(out, 'big2.jpg')
  await sharp(img).resize(6000, 4000, { fit: 'cover' }).flop().modulate({ hue: 40 }).jpeg({ quality: 92 }).toFile(big2)

  const app = process.env.PF_EXE
    ? await electron.launch({ executablePath: process.env.PF_EXE, args: [big] })
    : await electron.launch({ args: ['.', big], cwd: path.join(__dirname, '..') })
  // Main process: a timer every 20 ms; any lateness is time the main process was blocked.
  await app.evaluate(() => {
    globalThis.__lag = 0
    let last = Date.now()
    setInterval(() => {
      const n = Date.now()
      globalThis.__lag = Math.max(globalThis.__lag, n - last - 20)
      last = n
    }, 20)
  })
  const win = await app.firstWindow()
  autoClose(win)
  win.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()))
  await win.setViewportSize({ width: 1440, height: 860 }).catch(() => {})
  // Window: the longest gap between animation frames.
  const watch = () =>
    win.evaluate(() => {
      if (window.__gap !== undefined) return
      window.__gap = 0
      let last = performance.now()
      const tick = (t) => {
        window.__gap = Math.max(window.__gap, t - last)
        last = t
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  const results = []
  const cdp = process.env.JANK_PROFILE ? await win.context().newCDPSession(win) : null
  if (cdp) await cdp.send('Profiler.enable')
  const step = async (name, fn) => {
    await watch()
    await win.evaluate(() => (window.__gap = 0))
    await app.evaluate(() => (globalThis.__lag = 0))
    if (cdp) await cdp.send('Profiler.start')
    const trace = process.env.JANK_TRACE ? [] : null
    if (trace) {
      cdp.on('Tracing.dataCollected', (d) => trace.push(...d.value))
      await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,blink,cc,gpu', transferMode: 'ReportEvents' })
    }
    const t = Date.now()
    await fn()
    const ms = Date.now() - t
    if (trace) {
      const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r))
      await cdp.send('Tracing.end')
      await done
      cdp.removeAllListeners('Tracing.dataCollected')
      const names = new Map(trace.filter((e) => e.name === 'thread_name').map((e) => [`${e.pid}:${e.tid}`, e.args.name]))
      const long = trace
        .filter((e) => e.ph === 'X' && e.dur > 50000)
        .map((e) => ({ t: names.get(`${e.pid}:${e.tid}`) || e.tid, n: e.name, ms: Math.round(e.dur / 1000), a: JSON.stringify(e.args).slice(0, 120) }))
        .sort((a, b) => b.ms - a.ms)
        .slice(0, 12)
      for (const e of long) console.log(`      [trace] ${e.ms} ms  ${e.t}  ${e.n}  ${e.a}`)
    }
    if (cdp) {
      const { profile } = await cdp.send('Profiler.stop')
      const dt = new Map(profile.nodes.map((n) => [n.id, 0]))
      for (let i = 0; i < profile.samples.length; i++) dt.set(profile.samples[i], dt.get(profile.samples[i]) + (profile.timeDeltas[i] || 0))
      const by = new Map()
      for (const n of profile.nodes) {
        const f = n.callFrame
        if (f.functionName === '(idle)') continue
        const k = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`
        by.set(k, (by.get(k) || 0) + dt.get(n.id) / 1000)
      }
      const top = [...by].sort((a, b) => b[1] - a[1]).filter((x) => x[1] > 20).slice(0, 8)
      for (const [k, v] of top) console.log(`      ${Math.round(v)} ms  ${k}`)
    }
    const gap = Math.round(await win.evaluate(() => window.__gap))
    const lag = Math.round(await app.evaluate(() => globalThis.__lag))
    const bad = gap > LIMIT || lag > LIMIT
    results.push({ name, ms, gap, lag, bad })
    console.log(`${bad ? '✗' : '✓'} ${name}: ${ms} ms, window frame gap ${gap} ms, main process ${lag} ms`)
  }
  // The step on screen, e.g. "2 加水印": a new result always changes it.
  const films = () => win.locator('.film-item.on').innerText()
  const newFilm = async (n) => {
    const t = Date.now()
    while ((await films()) === n) {
      if (Date.now() - t > 90000) {
        await win.screenshot({ path: path.join(out, 'stuck.png') })
        throw new Error('no new step after 90 s (see stuck.png)')
      }
      await win.waitForTimeout(50)
    }
  }

  await step('open 24 MP', () => win.waitForSelector('.stage img', { timeout: 60000 }))
  await win.waitForTimeout(1500)

  await step('edit: move slider', async () => {
    const el = win.locator('input[aria-label="亮度"]')
    const b = await el.boundingBox()
    await win.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2)
    await win.mouse.down()
    await win.mouse.move(b.x + b.width * 0.7, b.y + b.height / 2, { steps: 15 })
    await win.mouse.up()
    await win.waitForTimeout(300)
  })
  await step('edit: apply', async () => {
    const n = await films()
    await win.click('button:has-text("应用编辑")')
    await newFilm(n)
    await idle(win)
    await win.waitForTimeout(300)
  })
  await step('undo / redo', async () => {
    for (let i = 0; i < 3; i++) {
      await win.keyboard.press('Control+z')
      await win.waitForTimeout(150)
      await win.keyboard.press('Control+Shift+z')
      await win.waitForTimeout(150)
    }
    await win.keyboard.press('Control+z')
    await win.waitForTimeout(300)
  })
  await step('zoom and pan', async () => {
    const st = await win.locator('.stage').boundingBox()
    await win.mouse.move(st.x + st.width / 2, st.y + st.height / 2)
    for (let i = 0; i < 6; i++) await win.mouse.wheel(0, -240)
    await win.keyboard.press('Control+0')
    await win.waitForTimeout(300)
  })

  await step('cutout', async () => {
    await win.click('.tool-tab:has-text("抠图")')
    await win.click('.card:has-text("人像")')
    await win.click('button:has-text("开始抠图")')
    await idle(win)
    await win.waitForTimeout(300)
  })
  for (const look of ['商品主图', '虚化背景', '贴纸']) {
    await step(`cutout look: ${look}`, async () => {
      await win.click('.film-item >> nth=1')
      await win.waitForTimeout(200)
      await win.click(`.look:has-text("${look}")`)
      await idle(win)
      await win.waitForTimeout(300)
      if (!(await win.$$eval('.film-label', (els, l) => els.some((e) => e.textContent.includes(l)), look))) throw new Error(`${look} made nothing`)
    })
  }

  await win.click('.film-item >> nth=0')
  await win.waitForTimeout(300)
  await step('mosaic', async () => {
    await win.click('.tool-tab:has-text("马赛克")')
    await win.click('button:has-text("框选人脸")')
    await idle(win)
    const n = await films()
    await win.click('button:has-text("打上马赛克")')
    await idle(win)
    await newFilm(n)
    await win.waitForTimeout(300)
  })

  await win.click('.film-item >> nth=0')
  await step('add watermark (tiled)', async () => {
    await win.click('.tool-tab:has-text("水印")')
    await win.click('.inspector-tabs button:has-text("加水印")')
    await win.fill('.wm-text', '© 图刀 TuDao')
    await win.click('.segmented button:has-text("铺满")')
    await win.waitForTimeout(300)
    const n = await films()
    await win.click('button:has-text("添加水印")')
    await idle(win)
    await newFilm(n)
    await win.waitForTimeout(300)
  })

  await win.click('.film-item >> nth=0')
  await step('AI erase', async () => {
    await win.click('.tool-tab:has-text("AI 消除")')
    const st = await win.locator('.stage').boundingBox()
    await win.mouse.move(st.x + st.width * 0.45, st.y + st.height * 0.5)
    await win.mouse.down()
    await win.mouse.move(st.x + st.width * 0.55, st.y + st.height * 0.55, { steps: 20 })
    await win.mouse.up()
    const n = await films()
    await win.click('button:has-text("消除涂抹区域")')
    await idle(win)
    await newFilm(n)
    await win.waitForTimeout(300)
  })

  await win.click('.film-item >> nth=0')
  await step('ID photo: prepare', async () => {
    await win.click('.tool-tab:has-text("证件照")')
    await win.waitForSelector('.stage canvas.id-preview', { timeout: 120000 })
    await win.waitForTimeout(300)
  })
  await step('ID photo: change colour and size', async () => {
    await win.click('.swatch[title="白色"]')
    await win.click('.id-preset:has-text("二寸")')
    await win.click('.segmented button:has-text("6 寸排版")')
    await win.waitForTimeout(500)
  })
  await step('ID photo: make', async () => {
    await win.click('button:has-text("生成证件照")')
    await win.waitForSelector('.id-done', { timeout: 30000 })
    await win.waitForTimeout(300)
  })

  await step('open another 24 MP picture', async () => {
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })
    }, big2)
    await win.keyboard.press('Control+o')
    const t0 = Date.now()
    while (!(await win.evaluate(() => document.querySelectorAll('.film-item').length === 1))) {
      if (Date.now() - t0 > 60000) throw new Error('second picture did not open')
      await win.waitForTimeout(100)
    }
    await win.waitForTimeout(1500)
  })

  await win.screenshot({ path: path.join(out, 'last.png') })
  await app.close()
  const bad = results.filter((r) => r.bad)
  console.log(bad.length ? `${bad.length} step(s) froze the window: ${bad.map((r) => r.name).join(', ')}` : 'no freezes')
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
