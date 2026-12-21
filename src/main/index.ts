import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell } from 'electron'
import { dirname, join, basename, extname } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import sharp from 'sharp'
import type { MattingModel, RefineOp, UpscaleModel } from './engine'
import { EngineClient } from './engineClient'
import { detectHardware, memoryNote } from './hardware'
import type { FitSizeOptions } from './fitSize'
import type { VectorOptions } from './vectorize'
import type { RestoreOptions } from './restore'
import type { ScanOptions } from './scan'
import appIcon from '../../resources/icon.png?asset'

const isMac = process.platform === 'darwin'

// Only the portable ZIP has this marker. Installed builds use the OS user data folder.
// Tests point TUDAO_DATA elsewhere so the shipped folder stays clean.
if (process.env.TUDAO_DATA) app.setPath('userData', process.env.TUDAO_DATA)
else if (app.isPackaged && process.platform === 'win32' && existsSync(join(dirname(process.execPath), 'portable.txt'))) {
  app.setPath('userData', join(dirname(process.execPath), 'data'))
}

const resourcesDir = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
// The AI engine runs in its own process so heavy work never freezes the window.
const hw = detectHardware()
const engine = new EngineClient(join(resourcesDir, 'models'), join(resourcesDir, 'bin'), { maxModels: hw.limits.maxModels })

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff', 'gif', 'avif']

let win: BrowserWindow | null = null

function createWindow(): void {
  // Below about 1200 × 760 the canvas, panel and filmstrip start squeezing each other.
  // On small or heavily scaled screens, cap at the work area so the window still fits.
  const wa = screen.getPrimaryDisplay().workAreaSize
  const minWidth = Math.min(1200, wa.width)
  const minHeight = Math.min(760, wa.height)
  win = new BrowserWindow({
    width: Math.max(minWidth, Math.min(1440, wa.width)),
    height: Math.max(minHeight, Math.min(900, wa.height)),
    minWidth,
    minHeight,
    backgroundColor: '#1e1e20',
    title: '图刀',
    icon: appIcon,
    titleBarStyle: 'hidden',
    // Window buttons: drawn over the title bar on the right on Windows, traffic lights on the left on a Mac.
    ...(isMac ? { trafficLightPosition: { x: 16, y: 15 } } : { titleBarOverlay: { color: '#1e1e20', symbolColor: '#b4b4b9', height: 46 } }),
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  // 'ready-to-show' occasionally never fires (seen in dev mode), which leaves the
  // window hidden forever. Also show on load finish and after a short timeout.
  const reveal = (): void => {
    if (win && !win.isDestroyed() && !win.isVisible()) win.show()
  }
  win.once('ready-to-show', reveal)
  win.webContents.once('did-finish-load', reveal)
  win.webContents.once('did-fail-load', reveal)
  setTimeout(reveal, 3000)
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env['ELECTRON_RENDERER_URL']) win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

// Every image entering the app is normalized: EXIF rotation applied, sRGB, RGBA PNG.
// Pictures above this computer's limit are shrunk, so every tool stays smooth and nothing runs out of memory.
async function loadImage(path: string) {
  const raw = await readFile(path)
  let meta: sharp.Metadata | null = null
  try {
    meta = await sharp(raw, { limitInputPixels: false }).metadata()
  } catch {
    /* handled below */
  }
  if (!meta?.width || !meta.height) throw new Error('无法读取这张图片，文件可能已损坏，或不是图片格式')
  const pixels = meta.width * meta.height
  let img = sharp(raw, { animated: false, limitInputPixels: false }).rotate().toColourspace('srgb').ensureAlpha()
  const big = pixels > hw.limits.maxPixels
  if (big) {
    const side = Math.floor(Math.max(meta.width, meta.height) * Math.sqrt(hw.limits.maxPixels / pixels))
    img = img.resize(side, side, { fit: 'inside', kernel: 'lanczos3' })
  }
  const out = await img.png({ compressionLevel: 2 }).toBuffer({ resolveWithObject: true })
  const { width, height } = out.info
  return { name: basename(path), path, data: out.data, width, height, reduced: big ? { from: pixels, to: width * height } : undefined }
}

const outTooBig = (w: number, h: number, scale: number): void => {
  const px = w * h * scale * scale
  if (px > hw.limits.maxOutPixels)
    throw new Error(`放大后约 ${Math.round(px / 1e4)} 万像素，超出这台电脑能处理的大小。请选小一点的倍数，或先缩小图片`)
}

// An image path passed on the command line (e.g. dropped onto the exe) is opened at startup.
let initialFile = process.argv.slice(1).find((a) => IMAGE_EXT.includes(extname(a).slice(1).toLowerCase()) && existsSync(a)) ?? null

// A Mac hands over files opened from Finder (double-click, dropped on the Dock icon) as an event instead.
app.on('open-file', (e, path) => {
  e.preventDefault()
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) win.webContents.send('file:openRequest', path)
  else initialFile = path
})

// The Mac menu bar. Undo and the other picture shortcuts are left to the window, so ⌘Z undoes a picture step.
function macMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: '图刀',
        submenu: [
          { role: 'hide', label: '隐藏图刀' },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
          { role: 'quit', label: '退出图刀' }
        ]
      },
      {
        label: '编辑',
        submenu: [
          { role: 'cut', label: '剪切' },
          { role: 'copy', label: '拷贝' },
          { role: 'paste', label: '粘贴' },
          { role: 'selectAll', label: '全选' }
        ]
      },
      {
        label: '窗口',
        submenu: [
          { role: 'minimize', label: '最小化' },
          { role: 'zoom', label: '缩放' },
          { role: 'close', label: '关闭窗口' }
        ]
      }
    ])
  )
}

function registerIpc(): void {
  ipcMain.handle('app:info', async () => ({ ...(await engine.call('info')), version: app.getVersion(), hw, memory: memoryNote() }))
  ipcMain.handle('task:cancel', () => engine.cancel())
  ipcMain.handle('app:initialFile', () => initialFile)
  ipcMain.handle('ai:warmup', (_e, kind: MattingModel | 'lama' | 'ocr') => engine.call('warmup', [kind]))

  ipcMain.handle('file:open', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: '打开图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: IMAGE_EXT }]
    })
    if (r.canceled || !r.filePaths[0]) return null
    return loadImage(r.filePaths[0])
  })

  ipcMain.handle('file:pickOpen', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: '打开图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: IMAGE_EXT }]
    })
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
  })

  ipcMain.handle('file:openPath', (_e, path: string) => {
    if (!IMAGE_EXT.includes(extname(path).slice(1).toLowerCase())) throw new Error('不支持的文件格式')
    return loadImage(path)
  })

  ipcMain.handle('file:pickSave', async (_e, suggested: string) => {
    const r = await dialog.showSaveDialog(win!, {
      title: '导出图片',
      defaultPath: suggested,
      filters: [
        { name: 'PNG（保留透明）', extensions: ['png'] },
        { name: 'JPEG', extensions: ['jpg'] },
        { name: 'WebP', extensions: ['webp'] }
      ]
    })
    return r.canceled || !r.filePath ? null : r.filePath
  })

  ipcMain.handle('file:write', async (_e, data: Uint8Array, path: string) => {
    const ext = extname(path).slice(1).toLowerCase()
    const img = sharp(Buffer.from(data), { limitInputPixels: false })
    let out: Buffer
    if (ext === 'jpg' || ext === 'jpeg') out = await img.flatten({ background: '#ffffff' }).jpeg({ quality: 95, mozjpeg: true }).toBuffer()
    else if (ext === 'webp') out = await img.webp({ quality: 95 }).toBuffer()
    else out = await img.png({ compressionLevel: 6 }).toBuffer()
    await writeFile(path, out)
    return path
  })

  // Saves already-encoded bytes as they are (used by the size tool, so the file size stays exact).
  ipcMain.handle('file:saveRaw', async (_e, data: Uint8Array, suggested: string, ext: string) => {
    const names: Record<string, string> = { jpg: 'JPEG', png: 'PNG', webp: 'WebP', svg: 'SVG 矢量图' }
    const r = await dialog.showSaveDialog(win!, {
      title: '导出图片',
      defaultPath: suggested,
      filters: [{ name: names[ext] ?? ext.toUpperCase(), extensions: [ext] }]
    })
    if (r.canceled || !r.filePath) return null
    await writeFile(r.filePath, data)
    return r.filePath
  })

  ipcMain.handle('file:reveal', (_e, path: string) => shell.showItemInFolder(path))

  ipcMain.handle('ai:removeBg', (e, data: Uint8Array, opts: { model: MattingModel; background: string | null }) =>
    engine.call('removeBackground', [data, opts], e.sender)
  )

  ipcMain.handle(
    'ai:refine',
    (e, data: Uint8Array, opts: { model: MattingModel; background: string | null }, ops: RefineOp[]) =>
      engine.call('refineCutout', [data, opts, ops], e.sender)
  )

  ipcMain.handle('ai:detectText', (e, data: Uint8Array) => engine.call('detectText', [data], e.sender))

  ipcMain.handle('ai:idPrepare', (e, data: Uint8Array) => engine.call('idPhotoPrepare', [data], e.sender))

  ipcMain.handle('ai:faces', (e, data: Uint8Array) => engine.call('detectFaces', [data], e.sender))

  ipcMain.handle('ai:demosaic', (e, data: Uint8Array, mask: Uint8Array | null) =>
    engine.call('demosaic', [data, mask], e.sender)
  )

  ipcMain.handle('ai:scratches', (e, data: Uint8Array) => engine.call('findScratches', [data], e.sender))

  ipcMain.handle('ai:restore', async (e, data: Uint8Array, mask: Uint8Array | null, opts: RestoreOptions) => {
    if (opts.scale > 1) {
      const m = await sharp(Buffer.from(data)).metadata()
      outTooBig(m.width!, m.height!, opts.scale)
    }
    return engine.call('restorePhoto', [data, mask, opts], e.sender)
  })

  ipcMain.handle('ai:inpaint', (e, data: Uint8Array, mask: Uint8Array) => engine.call('inpaint', [data, mask], e.sender))

  ipcMain.handle('img:fitSize', (e, data: Uint8Array, opts: FitSizeOptions) =>
    engine.call('fitSize', [data, opts], e.sender)
  )

  ipcMain.handle('img:vectorize', (e, data: Uint8Array, opts: VectorOptions) => engine.call('vectorize', [data, opts], e.sender))

  ipcMain.handle('img:detectDocument', (e, data: Uint8Array) => engine.call('detectDocument', [data], e.sender))

  ipcMain.handle('img:scan', (e, data: Uint8Array, opts: ScanOptions) =>
    engine.call('scanDocument', [data, opts], e.sender)
  )

  ipcMain.handle('ai:upscale', async (e, data: Uint8Array, opts: { model: UpscaleModel; scale: 2 | 4; face?: boolean }) => {
    const m = await sharp(Buffer.from(data)).metadata()
    outTooBig(m.width!, m.height!, opts.scale)
    return engine.call('upscale', [data, opts], e.sender)
  })
}

app.whenReady().then(() => {
  app.setAppUserModelId('local.tudao')
  if (isMac) macMenu()
  registerIpc()
  engine.start()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  engine.stop()
  app.quit()
})
