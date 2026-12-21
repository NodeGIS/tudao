// After electron-builder: rename dist/win-unpacked to dist/TuDao, the folder users get.
// The old folder is replaced whole, so no settings or cache from test runs ship with it.
const { existsSync, rmSync, renameSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const dist = join(__dirname, '..', 'dist')
const out = join(dist, 'TuDao')
if (existsSync(join(out, 'data'))) throw new Error('Move dist/TuDao/data to a safe location before repackaging')
if (!existsSync(join(dist, 'win-unpacked', 'TuDao.exe'))) throw new Error('Missing packaged TuDao.exe')
rmSync(out, { recursive: true, force: true })
renameSync(join(dist, 'win-unpacked'), out)
rmSync(join(dist, 'builder-debug.yml'), { force: true })
if (existsSync(join(out, 'data'))) throw new Error('dist/TuDao/data should not exist')
// Add the marker after NSIS has packaged the installed version.
writeFileSync(join(out, 'portable.txt'), 'Keep this file next to TuDao.exe to store settings and cache in the data folder.\r\n')
console.log('  • packaged to dist/TuDao')
