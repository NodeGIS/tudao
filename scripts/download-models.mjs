// Downloads the AI models and the Real-ESRGAN and VTracer binaries into resources/.
// Usage: node scripts/download-models.mjs
import { chmodSync, createWriteStream, existsSync, mkdirSync, renameSync, statSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const res = join(root, 'resources')

const files = [
  {
    url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx',
    out: 'models/isnet-general-use.onnx'
  },
  {
    url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx',
    out: 'models/birefnet-general-lite.onnx'
  },
  {
    url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2net_human_seg.onnx',
    out: 'models/u2net-human-seg.onnx'
  },
  {
    url: 'https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx',
    out: 'models/lama.onnx'
  },
  // SAM 2.1 tiny (Apache-2.0). The .onnx files reference their .onnx_data by name, so keep the names.
  ...['vision_encoder.onnx', 'vision_encoder.onnx_data', 'prompt_encoder_mask_decoder.onnx', 'prompt_encoder_mask_decoder.onnx_data'].map((n) => ({
    url: `https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX/resolve/main/onnx/${n}`,
    out: `models/sam2/${n}`
  })),
  // PaddleOCR PP-OCRv4 text detection (Apache-2.0), ONNX build from RapidOCR.
  {
    url: 'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
    out: 'models/ocr-det.onnx'
  },
  // YuNet face detector (MIT), from OpenCV Zoo.
  {
    url: 'https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx',
    out: 'models/face-yunet.onnx'
  },
  // Scratch and tear detection from Microsoft's "Bringing Old Photos Back to Life" (MIT), ONNX export.
  // Pinned to one revision and checked, since it comes from a personal account.
  {
    url: 'https://huggingface.co/Saimon8420/old-photo-scratch-detection-web/resolve/fdaf4799eaeb7f0ad50ea9e88ac86505486ce3be/scratch_detection_fp16w.onnx',
    out: 'models/scratch-detect.onnx',
    sha256: '842a7bb191664c3746a635f5a0b9734098d2558712d047e902ef8d39abb96541'
  },
  // GFPGAN 1.4 face restoration (Apache-2.0), ONNX build from FaceFusion. Rebuilds faces under a mosaic.
  {
    url: 'https://github.com/facefusion/facefusion-assets/releases/download/models-3.0.0/gfpgan_1.4.onnx',
    out: 'models/face-restore-gfpgan.onnx'
  },
  // The upscaler program for the system this runs on (the package is built on its own system).
  {
    url: `https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-${process.platform === 'darwin' ? 'macos' : 'windows'}.zip`,
    out: 'downloads/realesrgan.zip',
    unzipTo: 'bin/realesrgan'
  },
  // VTracer (MIT) turns pictures into SVG vectors.
  {
    url: `https://github.com/visioncortex/vtracer/releases/download/0.6.4/${process.platform === 'darwin' ? 'vtracer-aarch64-apple-darwin.tar.gz' : 'vtracer-x86_64-pc-windows-msvc.zip'}`,
    out: `downloads/vtracer.${process.platform === 'darwin' ? 'tar.gz' : 'zip'}`,
    unzipTo: 'bin/vtracer'
  }
]

async function download(url, dest) {
  mkdirSync(dirname(dest), { recursive: true })
  const part = dest + '.part'
  const resp = await fetch(url, { redirect: 'follow' })
  if (!resp.ok) throw new Error(`${resp.status} ${url}`)
  const total = Number(resp.headers.get('content-length') || 0)
  let got = 0
  let last = 0
  const body = Readable.fromWeb(resp.body)
  body.on('data', (c) => {
    got += c.length
    const pct = total ? Math.floor((got / total) * 100) : 0
    if (pct >= last + 10) {
      last = pct
      console.log(`  ${dest.split(/[\\/]/).pop()} ${pct}%`)
    }
  })
  await pipeline(body, createWriteStream(part))
  renameSync(part, dest)
}

for (const f of files) {
  const dest = join(res, f.out)
  const target = f.unzipTo ? join(res, f.unzipTo) : dest
  if (existsSync(target) && (f.unzipTo || statSync(dest).size > 0)) {
    console.log(`skip ${f.out}`)
    continue
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      console.log(`get ${f.url}`)
      await download(f.url, dest)
      if (f.sha256 && createHash('sha256').update(readFileSync(dest)).digest('hex') !== f.sha256) {
        rmSync(dest)
        throw new Error('checksum mismatch')
      }
      break
    } catch (e) {
      console.log(`  attempt ${attempt} failed: ${e.message}`)
      if (attempt === 3) process.exit(1)
    }
  }
  if (f.unzipTo) {
    mkdirSync(target, { recursive: true })
    if (process.platform === 'win32' || dest.endsWith('.tar.gz')) execFileSync('tar', ['-xf', dest, '-C', target])
    else execFileSync('unzip', ['-oq', dest, '-d', target])
    rmSync(dest)
    if (target.endsWith('realesrgan') && process.platform !== 'win32') {
      const exe = join(target, 'realesrgan-ncnn-vulkan')
      if (!existsSync(exe)) throw new Error(`upscaler not found at ${exe}`)
      chmodSync(exe, 0o755)
    }
    if (target.endsWith('vtracer')) {
      const exe = join(target, process.platform === 'win32' ? 'vtracer.exe' : 'vtracer')
      if (!existsSync(exe)) throw new Error(`vtracer not found at ${exe}`)
      if (process.platform !== 'win32') chmodSync(exe, 0o755)
    }
  }
}
console.log('all done')
