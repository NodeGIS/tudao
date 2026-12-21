// Runs the AI engine in an Electron utility process, so model loading and
// inference never block the main process (which keeps the window responsive).
import sharp from 'sharp'
import { Engine, children } from './engine'
import { fitSize } from './fitSize'
import { detectDocument, scanDocument } from './scan'
import { vectorize, vtracerExe } from './vectorize'
import { existsSync } from 'node:fs'

const [modelsDir, binDir, optsJson] = process.argv.slice(2)
const engine = new Engine(modelsDir, binDir, optsJson ? JSON.parse(optsJson) : {})

export interface Request {
  id: number
  method: string
  args: unknown[]
}

const buf = (u: Uint8Array): Buffer => Buffer.from(u.buffer, u.byteOffset, u.byteLength)

async function describe(png: Buffer) {
  const meta = await sharp(png).metadata()
  return { data: new Uint8Array(png.buffer, png.byteOffset, png.byteLength), width: meta.width!, height: meta.height! }
}

async function handle(id: number, method: string, a: any[]): Promise<unknown> {
  switch (method) {
    case 'info': {
      const i = engine.info()
      i.models.vector = existsSync(vtracerExe(binDir))
      return i
    }
    case 'warmup':
      return engine.warmup(a[0])
    case 'removeBackground':
      return describe(await engine.removeBackground(buf(a[0]), a[1]))
    case 'refineCutout':
      return describe(await engine.refineCutout(buf(a[0]), a[1], a[2]))
    case 'detectText':
      return engine.detectText(buf(a[0]))
    case 'inpaint':
      return describe(await engine.inpaint(buf(a[0]), buf(a[1])))
    case 'detectFaces':
      return engine.detectFaces(buf(a[0]))
    case 'demosaic': {
      const r = await engine.demosaic(buf(a[0]), a[1] ? buf(a[1]) : null, (p) => process.parentPort.postMessage({ id, progress: p }))
      return { ...(await describe(r.png)), block: r.block }
    }
    case 'findScratches': {
      const r = await engine.findScratches(buf(a[0]))
      return { data: new Uint8Array(r.png.buffer, r.png.byteOffset, r.png.byteLength), count: r.count }
    }
    case 'restorePhoto': {
      const r = await engine.restorePhoto(buf(a[0]), a[1] ? buf(a[1]) : null, a[2], (p) => process.parentPort.postMessage({ id, progress: p }))
      return { ...(await describe(r.png)), faces: r.faces }
    }
    case 'upscale':
      return describe(await engine.upscalePhoto(buf(a[0]), a[1], (p) => process.parentPort.postMessage({ id, progress: p })))
    case 'fitSize': {
      const r = await fitSize(buf(a[0]), a[1], (p) => process.parentPort.postMessage({ id, progress: p }))
      // The viewport shows the decoded file, so what you see is what will be saved.
      const view = await sharp(r.data).ensureAlpha().png({ compressionLevel: 3 }).toBuffer()
      const { data, ...rest } = r
      return {
        ...(await describe(view)),
        file: { ...rest, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), bytes: data.length }
      }
    }
    case 'vectorize': {
      const r = await vectorize(buf(a[0]), a[1], binDir, (s) => engine.stage(s))
      const svg = r.svg
      return {
        ...(await describe(r.png)),
        file: { data: new Uint8Array(svg.buffer, svg.byteOffset, svg.byteLength), ext: 'svg', bytes: svg.length, width: r.width, height: r.height, quality: 100, scale: 1, padded: 0, ok: true },
        vector: { paths: r.paths, colors: r.colors, photoLike: r.photoLike }
      }
    }
    case 'idPhotoPrepare': {
      const { png, ...rest } = await engine.idPhotoPrepare(buf(a[0]))
      return { data: new Uint8Array(png.buffer, png.byteOffset, png.byteLength), ...rest }
    }
    case 'detectDocument':
      return detectDocument(buf(a[0]))
    case 'scanDocument': {
      const r = await scanDocument(buf(a[0]), a[1], (p) => process.parentPort.postMessage({ id, progress: p }))
      return { ...(await describe(r.png)), angle: r.angle }
    }
    default:
      console.error('unknown engine method', method)
      throw new Error('软件内部出错，请重启软件后再试')
  }
}

// Cancel ends this process. Windows ends the whole tree; elsewhere the upscaler is ended here.
process.on('SIGTERM', () => {
  for (const c of children) c.kill('SIGKILL')
  process.exit(0)
})

process.parentPort.on('message', async (e) => {
  const { id, method, args } = e.data as Request
  // Requests run one at a time (the window waits for each), so the step names go to this one.
  if (method !== 'warmup' && method !== 'info') engine.stage = (stage) => process.parentPort.postMessage({ id, stage })
  try {
    process.parentPort.postMessage({ id, result: await handle(id, method, args) })
  } catch (err) {
    console.error(`[engine] ${method} failed:`, err)
    process.parentPort.postMessage({ id, error: err instanceof Error ? err.message : String(err) })
  }
})
