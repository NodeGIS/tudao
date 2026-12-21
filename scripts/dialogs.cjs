// Popups block the window, so tests close them as they appear and log what they said.
// "没有完成" popups are errors; takeError() returns the latest one.
// Every suite loads this file, so this also keeps test settings and cache out of dist/TuDao.
process.env.TUDAO_DATA ||= require('node:path').join(require('node:os').tmpdir(), 'tudao-test-data')

const errors = []

function autoClose(win) {
  let on = true
  ;(async () => {
    while (on && !win.isClosed()) {
      try {
        const d = await win.$('.dialog-scrim .dialog')
        if (d) {
          const warn = (await d.getAttribute('class')).includes('warn')
          const text = (await d.innerText()).replace(/\s+/g, ' ').trim()
          console.log(`  [${warn ? '警告' : '提示'}] ${text}`)
          if (warn && text.startsWith('没有完成')) errors.push(text)
          await win.click('.dialog-actions .btn.blade', { timeout: 2000 })
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 200))
    }
  })()
  return () => (on = false)
}

async function takeError(win) {
  await win.waitForTimeout(500)
  return errors.pop()
}

module.exports = { autoClose, takeError }
