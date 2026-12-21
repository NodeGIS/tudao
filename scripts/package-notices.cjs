// Run before signing. Renderer libraries are bundled by Vite, so their license
// files would otherwise be left behind with the build-time dependencies.
const { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const bundled = new Set([
  'electron', 'react', 'react-dom', 'scheduler', 'zustand', 'lucide-react',
  '@fontsource/barlow', '@fontsource/barlow-semi-condensed'
])

exports.packageNotices = function packageNotices(root, resources, platform) {
  const licenses = join(resources, 'licenses')
  const index = readFileSync(join(resources, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  for (const name of ['LICENSE', ...Array.from(index.matchAll(/\]\((licenses\/[^)]+)\)/g), m => m[1])]) {
    if (!existsSync(join(resources, name))) throw new Error(`Missing packaged file: ${name}`)
  }

  const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const notices = new Map()
  for (const [path, pkg] of Object.entries(packages)) {
    if (!path) continue
    const name = path.split('node_modules/').pop()
    if (pkg.dev && !bundled.has(name)) continue
    const dir = join(root, path)
    if (!existsSync(dir) && pkg.optional) continue
    // These packages omit the upstream license. It is included in licenses/ instead.
    if (name === 'onnxruntime-node' || name === 'onnxruntime-common') continue
    const files = readdirSync(dir).filter(f => /^(licen[cs]e|copying|notice)(\..*)?$/i.test(f))
    // Prebuilt sharp packages document their native libraries in the README.
    if (name.startsWith('@img/sharp-')) {
      files.push('README.md')
      if (existsSync(join(dir, 'versions.json'))) files.push('versions.json')
    }
    if (!files.length) throw new Error(`No license found for ${name}@${pkg.version}`)
    const heading = `=== ${name}@${pkg.version} (${pkg.license}) ===`
    notices.set(heading, [heading, ...files.map(f => readFileSync(join(dir, f), 'utf8').trim())].join('\n\n'))
  }
  writeFileSync(join(licenses, 'npm.txt'), [...notices.values()].join('\n\n') + '\n')
  // electron-builder keeps this next to the Windows executable but removes it on macOS.
  if (platform === 'darwin') {
    copyFileSync(join(root, 'node_modules/electron/dist/LICENSES.chromium.html'), join(licenses, 'LICENSES.chromium.html'))
  }
}
