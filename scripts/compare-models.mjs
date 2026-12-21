// Runs each model in two copies (original and shrunk) on the same real photo and reports how far apart
// the raw outputs are, on the same device the app uses for each model.
// Usage: node scripts/compare-models.mjs <original dir> <shrunk dir> <photo>
import * as ort from 'onnxruntime-node'
import sharp from 'sharp'
import { join } from 'node:path'

const [a, b, photo] = process.argv.slice(2)
const CPU_ONLY = new Set(['birefnet-general-lite.onnx', 'lama.onnx'])

async function rgb(size, mean = [0, 0, 0], std = [1, 1, 1], scale = 1 / 255) {
  const { data } = await sharp(photo).resize(size, size, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const n = size * size
  const t = new Float32Array(3 * n)
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) t[c * n + i] = (data[i * 3 + c] * scale - mean[c]) / std[c]
  return new ort.Tensor('float32', t, [1, 3, size, size])
}
const IMNET = [[0.485, 0.456, 0.406], [0.229, 0.224, 0.225]]

const cases = {
  'birefnet-general-lite.onnx': async () => [await rgb(1024, ...IMNET)],
  'isnet-general-use.onnx': async () => [await rgb(1024, [0.5, 0.5, 0.5], [1, 1, 1])],
  'u2net-human-seg.onnx': async () => [await rgb(320, ...IMNET)],
  'face-restore-gfpgan.onnx': async () => [await rgb(512, [1, 1, 1], [1, 1, 1], 2 / 255)],
  'sam2/vision_encoder.onnx': async () => [await rgb(1024, ...IMNET)],
  'lama.onnx': async () => {
    const m = new Float32Array(512 * 512)
    for (let y = 180; y < 330; y++) for (let x = 200; x < 300; x++) m[y * 512 + x] = 1
    return [await rgb(512), new ort.Tensor('float32', m, [1, 1, 512, 512])]
  }
}

for (const [file, make] of Object.entries(cases)) {
  const inputs = await make()
  const ep = CPU_ONLY.has(file) ? ['cpu'] : ['dml', 'cpu']
  const run = async (dir) => {
    const s = await ort.InferenceSession.create(join(dir, file), { executionProviders: ep, logSeverityLevel: 3 })
    const feeds = Object.fromEntries(s.inputNames.map((n, i) => [n, inputs[i]]))
    await s.run(feeds) // first run includes setup
    const t = Date.now()
    const r = await s.run(feeds)
    const ms = Date.now() - t
    const out = r[s.outputNames[0]].data
    await s.release()
    return { out, ms }
  }
  const x = await run(a)
  const y = await run(b)
  let lo = Infinity, hi = -Infinity, sum = 0, max = 0
  for (let i = 0; i < x.out.length; i++) {
    const v = x.out[i]
    if (v < lo) lo = v
    if (v > hi) hi = v
    const d = Math.abs(v - y.out[i])
    sum += d
    if (d > max) max = d
  }
  const range = hi - lo || 1
  console.log(`${file}: mean diff ${((sum / x.out.length / range) * 100).toFixed(4)}% of range, max ${((max / range) * 100).toFixed(3)}%, ${x.ms} ms vs ${y.ms} ms`)
}
