// After electron-builder: rename dist/win-unpacked to dist/TuDao, the folder users get.
// The old folder is replaced whole, so no settings or cache from test runs ship with it.
const { existsSync, rmSync, renameSync } = require('node:fs')
const { join } = require('node:path')

const dist = join(__dirname, '..', 'dist')
const out = join(dist, 'TuDao')
rmSync(out, { recursive: true, force: true })
renameSync(join(dist, 'win-unpacked'), out)
rmSync(join(dist, 'builder-debug.yml'), { force: true })
if (existsSync(join(out, 'data'))) throw new Error('dist/TuDao/data should not exist')
console.log('  • packaged to dist/TuDao')
