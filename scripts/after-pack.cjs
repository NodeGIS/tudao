// electron-builder afterPack hook: drops onnxruntime builds for other systems, and on Windows
// puts our icon and file details into the exe. (Executable editing is turned off in the build
// config because it also tries to sign; rcedit from electron-builder's own cache does just the
// resource part.)
const { execFileSync } = require('node:child_process')
const { existsSync, readdirSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const os = require('node:os')
const { Arch } = require('builder-util')
const { packageNotices } = require('./package-notices.cjs')

function findRcedit() {
  // The rcedit package (a dev dependency) ships the program; electron-builder's cache is the fallback.
  const own = join(__dirname, '..', 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe')
  if (existsSync(own)) return own
  const base = join(process.env.LOCALAPPDATA || join(os.homedir(), 'AppData', 'Local'), 'electron-builder', 'Cache', 'winCodeSign')
  if (!existsSync(base)) return null
  for (const d of readdirSync(base)) {
    const p = join(base, d, 'rcedit-x64.exe')
    if (existsSync(p)) return p
  }
  return null
}

// onnxruntime-node ships its library for every system; a package needs only its own.
function dropOtherOnnxRuntimes(resources, platform, arch) {
  const bin = join(resources, 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v3')
  if (!existsSync(join(bin, platform, arch))) throw new Error(`onnxruntime-node for ${platform}/${arch} not found in ${bin}`)
  for (const p of readdirSync(bin)) {
    if (p !== platform) rmSync(join(bin, p), { recursive: true, force: true })
    else for (const a of readdirSync(join(bin, p))) if (a !== arch) rmSync(join(bin, p, a), { recursive: true, force: true })
  }
  console.log(`  • kept only the ${platform}/${arch} onnxruntime build`)
}

exports.default = async function afterPack(ctx) {
  const info = ctx.packager.appInfo
  const arch = Arch[ctx.arch]
  const resources = ctx.electronPlatformName === 'darwin'
    ? join(ctx.appOutDir, `${info.productFilename}.app`, 'Contents', 'Resources')
    : join(ctx.appOutDir, 'resources')
  dropOtherOnnxRuntimes(resources, ctx.electronPlatformName, arch)
  packageNotices(ctx.packager.projectDir, resources, ctx.electronPlatformName)
  if (ctx.electronPlatformName === 'darwin') {
    const app = join(ctx.appOutDir, `${info.productFilename}.app`)
    // Without a Developer ID certificate, sign ad-hoc: an unsigned app on Apple silicon is reported as damaged.
    // With one, electron-builder signs it properly after this.
    if (!process.env.CSC_LINK) {
      execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
      console.log('  • signed ad-hoc (no certificate)')
    }
    return
  }
  const exe = join(ctx.appOutDir, `${info.productFilename}.exe`)
  const rcedit = findRcedit()
  if (!rcedit) throw new Error('rcedit not found in the electron-builder cache; run a normal electron-builder build once to download it')
  const icon = join(ctx.packager.projectDir, 'build', 'icon.ico')
  execFileSync(rcedit, [
    exe,
    '--set-icon', icon,
    '--set-version-string', 'FileDescription', info.productName,
    '--set-version-string', 'ProductName', info.productName,
    '--set-version-string', 'OriginalFilename', `${info.productFilename}.exe`,
    '--set-version-string', 'CompanyName', info.companyName,
    '--set-version-string', 'LegalCopyright', info.copyright,
    '--set-file-version', info.version,
    '--set-product-version', info.version
  ])
  console.log('  • exe icon and details set')
}
