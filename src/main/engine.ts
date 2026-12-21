// AI engine: background removal (rembg models), click-to-refine (SAM 2), text detection (PP-OCR),
// inpainting (LaMa), upscaling (Real-ESRGAN).
// Kept free of Electron imports so it can be tested with plain Node.
import * as ort from 'onnxruntime-node'
import sharp from 'sharp'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { blendBack, findMosaic, sampleGrid } from './mosaic'
import { RESTORE_SIZE, alignToTemplate, pasteFace, warpFace } from './facerestore'
import { autoColor, dilate, findScratches, type RestoreOptions } from './restore'
import { YUNET_SIZE, crownY, decodeYunet, decontaminate, rotPt, type Face, type IdPrep, type Pt } from './idphoto'

export type MattingModel = 'birefnet' | 'isnet' | 'human'
export type UpscaleModel = 'photo' | 'anime'
export type Progress = (pct: number) => void

/** Programs the engine started (the upscaler), so they can be ended along with it. */
export const children = new Set<ChildProcess>()

// The graphics-card runtime for this system: DirectML on Windows, Core ML on a Mac.
const GPU_PROVIDER = process.platform === 'darwin' ? 'coreml' : 'dml'

const IMAGENET_MEAN = [0.485, 0.456, 0.406]
const IMAGENET_STD = [0.229, 0.224, 0.225]

// gpu: whether the graphics card runs this model well. BiRefNet (Swin) runs out of graphics memory even with
// 4 GB free (checked with onnxruntime 1.20 and 1.27); LaMa (FFT) fails on DirectML. Both stay on CPU.
const MATTING: Record<MattingModel, { file: string; size: number; std: number[]; sigmoid: boolean; gpu: boolean }> = {
  birefnet: { file: 'birefnet-general-lite.onnx', size: 1024, std: IMAGENET_STD, sigmoid: true, gpu: false },
  isnet: { file: 'isnet-general-use.onnx', size: 1024, std: [1, 1, 1], sigmoid: false, gpu: true },
  human: { file: 'u2net-human-seg.onnx', size: 320, std: IMAGENET_STD, sigmoid: false, gpu: true }
}

const LAMA_SIZE = 512
// Scratch and tear finder (Microsoft, "Bringing Old Photos Back to Life"); it looks at a copy
// shrunk to this long side, where big tears and creases are thin enough to recognise.
const SCRATCH_DET = 'scratch-detect.onnx'
const SCRATCH_LONG = 640
const SAM_ENCODER = 'sam2/vision_encoder.onnx'
const SAM_DECODER = 'sam2/prompt_encoder_mask_decoder.onnx'
const SAM_SIZE = 1024
const SAM_MASK = 256
const OCR_DET = 'ocr-det.onnx'
const FACE_DET = 'face-yunet.onnx'
const FACE_RESTORE = 'face-restore-gfpgan.onnx'
const LOADING = '正在准备 AI 模型，第一次使用会慢一些'
const MISSING = '软件文件不完整，缺少 AI 组件。请重新解压完整的软件包'
// Results are kept in memory and re-encoded on export, so a fast PNG level is enough here.
const PNG_FAST = 2

export interface RefinePoint {
  kind?: 'point'
  x: number
  y: number
  keep: boolean
}

// A freehand brush stroke in image pixels: `pts` is a flat [x0, y0, x1, y1, ...] list.
export interface RefineStroke {
  kind: 'stroke'
  keep: boolean
  size: number
  pts: number[]
}

export type RefineOp = RefinePoint | RefineStroke

export interface TextBox {
  x: number
  y: number
  w: number
  h: number
  score: number
}

// An input image decoded once and reused by matting, SAM and composing.
interface Decoded {
  key: string
  W: number
  H: number
  rgba: Buffer
}

export interface EngineInfo {
  device: 'gpu' | 'cpu'
  models: Record<string, boolean>
}

export class Engine {
  private modelsDir: string
  private binDir: string
  private sessions = new Map<string, Promise<ort.InferenceSession>>()
  private gpuOk: boolean | null = null
  private decoded: Decoded | null = null
  private mattes = new Map<string, Promise<Buffer>>()
  private samEmb: { key: string; p: Promise<ort.InferenceSession.OnnxValueMapType> } | null = null
  private samMasks = new Map<string, Float32Array | null>()
  private loading = new Set<string>()
  private maxModels: number
  /** Called with a short, plain step name ("正在识别主体") while a request runs. */
  stage: (s: string) => void = () => {}

  constructor(modelsDir: string, binDir: string, opts: { maxModels?: number } = {}) {
    this.modelsDir = resolve(modelsDir)
    this.binDir = resolve(binDir)
    this.maxModels = opts.maxModels ?? 5
  }

  info(): EngineInfo {
    const has = (f: string) => existsSync(join(this.modelsDir, f))
    return {
      device: this.gpuOk === false ? 'cpu' : 'gpu',
      models: {
        birefnet: has(MATTING.birefnet.file),
        isnet: has(MATTING.isnet.file),
        human: has(MATTING.human.file),
        lama: has('lama.onnx'),
        sam: has(SAM_ENCODER) && has(SAM_DECODER),
        ocr: has(OCR_DET),
        face: has(FACE_DET),
        faceRestore: has(FACE_RESTORE),
        upscale: existsSync(this.esrganExe())
      }
    }
  }

  // Load a model on the graphics card, falling back to CPU. Loads are shared, so a warm-up
  // and a real request for the same model never load it twice. Keeps at most 5 models in memory.
  private session(file: string, gpu: boolean): Promise<ort.InferenceSession> {
    const cached = this.sessions.get(file)
    if (cached) {
      this.sessions.delete(file)
      this.sessions.set(file, cached)
      if (this.loading.has(file)) this.stage(LOADING)
      return cached
    }
    this.stage(LOADING)
    this.loading.add(file)
    const p = this.load(file, gpu)
    this.sessions.set(file, p)
    p.catch(() => this.sessions.delete(file)).finally(() => this.loading.delete(file))
    while (this.sessions.size > this.maxModels) {
      const oldest = this.sessions.keys().next().value as string
      const old = this.sessions.get(oldest)!
      this.sessions.delete(oldest)
      old.then((x) => x.release()).catch(() => {})
    }
    return p
  }

  private async load(file: string, gpu: boolean): Promise<ort.InferenceSession> {
    const path = join(this.modelsDir, file)
    if (!existsSync(path)) throw new Error(MISSING)
    if (gpu && this.gpuOk !== false) {
      try {
        const s = await ort.InferenceSession.create(path, { executionProviders: [GPU_PROVIDER, 'cpu'], logSeverityLevel: 3 })
        this.gpuOk = true
        return s
      } catch {
        this.gpuOk = false
      }
    }
    return ort.InferenceSession.create(path, { executionProviders: ['cpu'], logSeverityLevel: 3 })
  }

  // Start loading a model in the background so the first real use is fast.
  warmup(kind: MattingModel | 'lama' | 'ocr'): void {
    // A warm-up is silent: it must not show "preparing" on a request that is running.
    const stage = this.stage
    this.stage = () => {}
    const p =
      kind === 'lama'
        ? this.session('lama.onnx', false)
        : kind === 'ocr'
          ? this.session(OCR_DET, false)
          : this.session(MATTING[kind].file, MATTING[kind].gpu)
    this.stage = stage
    p.catch(() => {})
  }

  private async decode(input: Buffer): Promise<Decoded> {
    const key = createHash('sha1').update(input).digest('hex')
    if (this.decoded?.key === key) return this.decoded
    const r = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    this.decoded = { key, W: r.info.width, H: r.info.height, rgba: r.data }
    return this.decoded
  }

  // Full-resolution alpha matte (W*H bytes), cached for the last two image/model pairs.
  private matte(src: Decoded, model: MattingModel): Promise<Buffer> {
    const k = `${src.key}:${model}`
    const hit = this.mattes.get(k)
    if (hit) return hit
    const p = this.computeMatte(src, model)
    this.mattes.set(k, p)
    p.catch(() => this.mattes.delete(k))
    while (this.mattes.size > 2) this.mattes.delete(this.mattes.keys().next().value as string)
    return p
  }

  private async computeMatte(src: Decoded, model: MattingModel): Promise<Buffer> {
    const cfg = MATTING[model]
    const S = cfg.size
    const { W, H } = src

    // Preprocess like rembg: resize, divide by max, normalize.
    const small = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } })
      .removeAlpha()
      .resize(S, S, { fit: 'fill', kernel: 'lanczos3' })
      .raw()
      .toBuffer()
    let max = 1
    for (let i = 0; i < small.length; i++) if (small[i] > max) max = small[i]
    const plane = S * S
    const tensor = new Float32Array(3 * plane)
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) {
        tensor[c * plane + i] = (small[i * 3 + c] / max - IMAGENET_MEAN[c]) / cfg.std[c]
      }
    }

    const sess = await this.session(cfg.file, cfg.gpu)
    this.stage('正在识别主体')
    const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', tensor, [1, 3, S, S]) })
    const pred = out[sess.outputNames[0]].data as Float32Array

    let lo = Infinity
    let hi = -Infinity
    const p = new Float32Array(plane)
    for (let i = 0; i < plane; i++) {
      const v = cfg.sigmoid ? 1 / (1 + Math.exp(-pred[i])) : pred[i]
      p[i] = v
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    const range = hi - lo || 1
    const mask8 = Buffer.alloc(plane)
    for (let i = 0; i < plane; i++) mask8[i] = Math.round(((p[i] - lo) / range) * 255)

    const mask = await sharp(mask8, { raw: { width: S, height: S, channels: 1 } })
      .resize(W, H, { fit: 'fill', kernel: 'lanczos3' })
      .extractChannel(0)
      .raw()
      .toBuffer()
    // Respect transparency the input already had.
    for (let i = 0; i < W * H; i++) mask[i] = Math.round((mask[i] * src.rgba[i * 4 + 3]) / 255)
    return mask
  }

  private async compose(src: Decoded, alpha: Uint8Array, background: string | null, level = PNG_FAST): Promise<Buffer> {
    this.stage('正在生成结果')
    const { W, H } = src
    const rgba = Buffer.from(src.rgba)
    for (let i = 0; i < W * H; i++) rgba[i * 4 + 3] = alpha[i]
    let img = sharp(rgba, { raw: { width: W, height: H, channels: 4 } })
    if (background) img = sharp(await img.flatten({ background }).png({ compressionLevel: 1 }).toBuffer())
    return img.png({ compressionLevel: level }).toBuffer()
  }

  async removeBackground(input: Buffer, opts: { model: MattingModel; background: string | null }): Promise<Buffer> {
    const src = await this.decode(input)
    const mask = await this.matte(src, opts.model)
    // Get SAM ready in the background so the first correction click is quick.
    if (this.info().models.sam) this.samEmbed(src).catch(() => {})
    return this.compose(src, mask, opts.background)
  }

  private samEmbed(src: Decoded): Promise<ort.InferenceSession.OnnxValueMapType> {
    if (this.samEmb?.key === src.key) return this.samEmb.p
    const p = (async () => {
      const { W, H } = src
      const raw = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } })
        .removeAlpha()
        .resize(SAM_SIZE, SAM_SIZE, { fit: 'fill' })
        .raw()
        .toBuffer()
      const plane = SAM_SIZE * SAM_SIZE
      const t = new Float32Array(3 * plane)
      for (let i = 0; i < plane; i++) {
        for (let c = 0; c < 3; c++) t[c * plane + i] = (raw[i * 3 + c] / 255 - IMAGENET_MEAN[c]) / IMAGENET_STD[c]
      }
      const sess = await this.session(SAM_ENCODER, true)
      this.stage('正在分析画面')
      return sess.run({ pixel_values: new ort.Tensor('float32', t, [1, 3, SAM_SIZE, SAM_SIZE]) })
    })()
    this.samEmb = { key: src.key, p }
    this.samMasks.clear()
    p.catch(() => {
      if (this.samEmb?.p === p) this.samEmb = null
    })
    return p
  }

  // SAM logits (256x256) for the object under one click, or null when SAM finds no object there.
  private async samMask(src: Decoded, x: number, y: number): Promise<Float32Array | null> {
    const k = `${src.key}:${Math.round(x)},${Math.round(y)}`
    if (this.samMasks.has(k)) return this.samMasks.get(k)!
    const emb = await this.samEmbed(src)
    const sess = await this.session(SAM_DECODER, false)
    const r = await sess.run({
      input_points: new ort.Tensor('float32', Float32Array.from([(x / src.W) * SAM_SIZE, (y / src.H) * SAM_SIZE]), [1, 1, 1, 2]),
      input_labels: new ort.Tensor('int64', BigInt64Array.from([1n]), [1, 1, 1]),
      input_boxes: new ort.Tensor('float32', new Float32Array(0), [1, 0, 4]),
      'image_embeddings.0': emb['image_embeddings.0'],
      'image_embeddings.1': emb['image_embeddings.1'],
      'image_embeddings.2': emb['image_embeddings.2']
    })
    const iou = r.iou_scores.data as Float32Array
    const objectScore = (r.object_score_logits.data as Float32Array)[0]
    let best = 0
    for (let i = 1; i < iou.length; i++) if (iou[i] > iou[best]) best = i
    const n = SAM_MASK * SAM_MASK
    const all = r.pred_masks.data as Float32Array
    const m = objectScore > 0 ? all.slice(best * n, best * n + n) : null
    this.samMasks.set(k, m)
    return m
  }

  // Cutout with corrections: each click selects the object under it with SAM, then adds it to
  // (keep) or removes it from (remove) the automatic matte, in click order. The matte keeps its
  // fine edges everywhere the clicks don't touch.
  async refineCutout(
    input: Buffer,
    opts: { model: MattingModel; background: string | null },
    ops: RefineOp[]
  ): Promise<Buffer> {
    const src = await this.decode(input)
    // Brush strokes don't need SAM, so only wait for its embedding when there are clicks.
    const needSam = ops.some((o) => o.kind !== 'stroke')
    const [matte] = await Promise.all([this.matte(src, opts.model), needSam ? this.samEmbed(src) : null])
    const { W, H } = src
    const alpha = Uint8Array.from(matte)
    // Applied in the order the user made them, so a later step can undo part of an earlier one.
    for (const op of ops) {
      if (op.kind === 'stroke') {
        applyStroke(alpha, W, H, op)
        continue
      }
      const logits = await this.samMask(src, op.x, op.y)
      if (logits) applySamMask(alpha, W, H, logits, op.keep)
    }
    return this.compose(src, alpha, opts.background, 1)
  }

  // Faces in the image, biggest first. YuNet takes a 640 × 640 BGR image (0–255), letterboxed.
  private async faces(src: Decoded): Promise<Face[]> {
    const { W, H } = src
    const k = Math.max(W, H) / YUNET_SIZE
    const w = Math.max(1, Math.round(W / k))
    const h = Math.max(1, Math.round(H / k))
    const raw = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } })
      .flatten({ background: '#000000' })
      .resize(w, h, { fit: 'fill' })
      .extend({ right: YUNET_SIZE - w, bottom: YUNET_SIZE - h, background: '#000000' })
      .raw()
      .toBuffer()
    const plane = YUNET_SIZE * YUNET_SIZE
    const t = new Float32Array(3 * plane)
    for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) t[c * plane + i] = raw[i * 3 + (2 - c)]
    const sess = await this.session(FACE_DET, false)
    this.stage('正在查找人脸')
    const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, YUNET_SIZE, YUNET_SIZE]) })
    const planes: Record<string, Float32Array> = {}
    for (const n of sess.outputNames) planes[n] = out[n].data as Float32Array
    return decodeYunet(planes, k).sort((a, b) => b.w * b.h - a.w * a.h)
  }

  // ID photo, first step: the person cut out with the head levelled, plus where the face is.
  async idPhotoPrepare(input: Buffer): Promise<IdPrep> {
    const src = await this.decode(input)
    const { W, H } = src
    const found = await this.faces(src)
    if (found.length === 0) throw new Error('没有找到人脸，请换一张正面、脸部清晰的照片')
    const f = found[0]
    if (f.w < 60) throw new Error('人脸太小，请换一张人像更大、更清晰的照片')

    // Level the eyes (small tilts only; a big angle is more likely a detection slip).
    const tilt = (Math.atan2(f.eyeR[1] - f.eyeL[1], f.eyeR[0] - f.eyeL[0]) * 180) / Math.PI
    const rot = Math.abs(tilt) > 0.3 && Math.abs(tilt) < 20 ? -tilt : 0

    // Work on a region around the head and shoulders. Where the photo stops short of it (a
    // shoulder cut off by the frame), its edge pixels are carried outwards, so the person
    // still fills the ID photo instead of ending in a straight line.
    const cx = (f.eyeL[0] + f.eyeR[0]) / 2
    const x0 = Math.floor(cx - f.w * 2.6)
    const x1 = Math.ceil(cx + f.w * 2.6)
    const y0 = Math.floor(f.y - f.h * 1.6)
    const y1 = Math.ceil(f.y + f.h * 4.2)
    const rw = x1 - x0
    const rh = y1 - y0
    const cl = Math.max(0, x0)
    const ct = Math.max(0, y0)
    const cw = Math.min(W, x1) - cl
    const ch = Math.min(H, y1) - ct
    const scale = Math.min(1, 1600 / Math.max(rw, rh))
    // Crop first, then rotate (sharp applies rotate before extract in one pipeline).
    const crop = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } })
      .extract({ left: cl, top: ct, width: cw, height: ch })
      .extend({ left: cl - x0, top: ct - y0, right: x1 - (cl + cw), bottom: y1 - (ct + ch), extendWith: 'copy' })
      .raw()
      .toBuffer()
    const rotated = await sharp(crop, { raw: { width: rw, height: rh, channels: 4 } })
      .rotate(rot, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .raw()
      .toBuffer({ resolveWithObject: true })
    const tw = Math.max(1, Math.round(rotated.info.width * scale))
    const th = Math.max(1, Math.round(rotated.info.height * scale))
    const rgba = await sharp(rotated.data, { raw: { width: rotated.info.width, height: rotated.info.height, channels: 4 } })
      .resize(tw, th, { fit: 'fill', kernel: 'lanczos3' })
      .raw()
      .toBuffer()

    // Face geometry in the new pixels.
    const c: Pt = [rw / 2, rh / 2]
    const d: Pt = [rotated.info.width / 2, rotated.info.height / 2]
    const map = (p: Pt): Pt => {
      const q = rotPt([p[0] - x0, p[1] - y0], rot, c, d)
      return [q[0] * scale, q[1] * scale]
    }
    const centre = map([f.x + f.w / 2, f.y + f.h / 2])
    const face: Face = {
      x: centre[0] - (f.w * scale) / 2,
      y: centre[1] - (f.h * scale) / 2,
      w: f.w * scale,
      h: f.h * scale,
      score: f.score,
      eyeL: map(f.eyeL),
      eyeR: map(f.eyeR),
      nose: map(f.nose),
      mouthL: map(f.mouthL),
      mouthR: map(f.mouthR)
    }

    const region: Decoded = { key: `${src.key}:id`, W: tw, H: th, rgba }
    const model: MattingModel = existsSync(join(this.modelsDir, MATTING.birefnet.file)) ? 'birefnet' : 'human'
    const alpha = await this.matte(region, model)
    for (let i = 0; i < tw * th; i++) rgba[i * 4 + 3] = alpha[i]
    decontaminate(rgba, tw, th, tw / 1200)

    const chin = face.y + face.h
    const crown = crownY(alpha, tw, th, face, chin)
    const png = await sharp(rgba, { raw: { width: tw, height: th, channels: 4 } }).png({ compressionLevel: 3 }).toBuffer()
    return {
      png,
      width: tw,
      height: th,
      face,
      crown: crown.y,
      crownGuessed: crown.guessed,
      chin,
      angle: rot,
      shortBottom: H - (f.y + f.h) < f.h * 0.6,
      faces: found.length
    }
  }

  // Face boxes (for "auto-select faces" when adding a mosaic), largest first, in image pixels.
  async detectFaces(input: Buffer): Promise<{ x: number; y: number; w: number; h: number }[]> {
    const found = await this.faces(await this.decode(input))
    return found.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }))
  }

  /**
   * Rebuild a pixelated (mosaic) area. Finds the block grid and takes one colour per block, grows
   * that tiny picture back smoothly, then lets a face-restoration model redraw any face in it.
   * This makes a believable picture, not the original one: what was inside each block is gone.
   * maskPng (optional): where the mosaic is; without it the mosaic is found automatically.
   */
  async demosaic(input: Buffer, maskPng: Buffer | null, onProgress?: Progress): Promise<{ png: Buffer; block: number; faces: number }> {
    const src = await this.decode(input)
    const { W, H } = src
    let user: Uint8Array | null = null
    if (maskPng) {
      const a = await sharp(maskPng).ensureAlpha().extractChannel(3).resize(W, H, { fit: 'fill' }).raw().toBuffer()
      user = new Uint8Array(W * H)
      let any = 0
      for (let i = 0; i < W * H; i++) if (a[i] > 127) (user[i] = 1), any++
      if (!any) user = null
    }
    this.stage('正在查找马赛克')
    const m = findMosaic(src.rgba, W, H, user)
    if (!m) throw new Error(user ? '圈出的地方没认出马赛克方块，可以改用“直接抹掉”' : '没有找到马赛克，请用画笔圈出打码的地方再试')
    onProgress?.(10)
    const g = sampleGrid(src.rgba, W, H, m)
    const tw = g.gw * m.s
    const th = g.gh * m.s
    // Grid back to full size: smooth, so no blocks and no made-up edges.
    const patch = await sharp(g.rgb, { raw: { width: g.gw, height: g.gh, channels: 3 } })
      .resize(tw, th, { fit: 'fill', kernel: 'cubic' })
      .raw()
      .toBuffer()
    const out = Buffer.from(src.rgba)
    const weight = blendBack(out, W, H, m, patch, tw, th, g.ox, g.oy)
    onProgress?.(30)

    // Faces inside the mosaic get redrawn by the face model.
    const restored = this.faceRestoreModel()
      ? await this.restoreFaces(`${src.key}:demosaic`, out, W, H, weight, 1, (p) => onProgress?.(30 + p * 0.7))
      : 0
    const png = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: PNG_FAST }).toBuffer()
    return { png, block: m.s, faces: restored }
  }

  /**
   * Redraw every face in `rgba` with the face model (in place). `limit` keeps faces whose centre
   * is outside it untouched and fades the change at its edge; `strength` 0…1 mixes in the
   * original. Returns how many faces were redrawn.
   */
  private async restoreFaces(key: string, rgba: Buffer, W: number, H: number, limit: Float32Array | null, strength: number, onProgress?: Progress): Promise<number> {
    const model = this.faceRestoreModel()
    if (!model) throw new Error(MISSING)
    const found = (await this.faces({ key, W, H, rgba })).filter(
      (f) => f.w >= 16 && (!limit || limit[Math.round(f.y + f.h / 2) * W + Math.round(f.x + f.w / 2)] > 0.5)
    )
    const sess = await this.session(model, true)
    if (found.length) this.stage(found.length > 1 ? `正在修复人脸（共 ${found.length} 张）` : '正在修复人脸')
    let done = 0
    for (const f of found) {
      const mat = alignToTemplate([f.eyeL, f.eyeR, f.nose, f.mouthL, f.mouthR])
      const t = warpFace(rgba, W, H, mat)
      const r = await sess.run({ input: new ort.Tensor('float32', t, [1, 3, RESTORE_SIZE, RESTORE_SIZE]) })
      pasteFace(rgba, W, H, mat, r[sess.outputNames[0]].data as Float32Array, limit, strength)
      done++
      onProgress?.((100 * done) / found.length)
    }
    return done
  }

  /**
   * Tears, creases and scratches marked by the detection model on a shrunk copy, enlarged back
   * to W × H (1 = damage). On faces only marks reaching across most of the face count, since
   * eyes and brows can look like marks at that size.
   */
  private async findTears(gray: Buffer, W: number, H: number, faces: Face[]): Promise<Uint8Array> {
    const f = Math.max(1, Math.max(W, H) / SCRATCH_LONG)
    const w = Math.max(16, Math.round(W / f / 16) * 16)
    const h = Math.max(16, Math.round(H / f / 16) * 16)
    const small = await sharp(gray, { raw: { width: W, height: H, channels: 1 } }).resize(w, h, { fit: 'fill' }).extractChannel(0).raw().toBuffer()
    const t = new Float32Array(w * h)
    for (let i = 0; i < t.length; i++) t[i] = small[i] / 127.5 - 1
    const sess = await this.session(SCRATCH_DET, false)
    const r = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', t, [1, 1, h, w]) })
    const prob = r[sess.outputNames[0]].data as Float32Array
    const sx = w / W
    const sy = h / H
    const boxes = faces.map((o) => ({ x0: o.x * sx, x1: (o.x + o.w) * sx, y0: o.y * sy, y1: (o.y + o.h) * sy, w: o.w * sx }))
    const mark = new Uint8Array(w * h)
    for (let i = 0; i < w * h; i++) mark[i] = prob[i] >= 0.4 ? 1 : 0
    // Drop short marks that sit inside a face.
    const seen = new Uint8Array(w * h)
    const stack: number[] = []
    for (let s = 0; s < w * h; s++) {
      if (!mark[s] || seen[s]) continue
      const comp: number[] = []
      stack.push(s)
      seen[s] = 1
      let x0 = w, x1 = 0, y0 = h, y1 = 0
      while (stack.length) {
        const i = stack.pop()!
        comp.push(i)
        const x = i % w
        const y = (i - x) / w
        x0 = Math.min(x0, x)
        x1 = Math.max(x1, x)
        y0 = Math.min(y0, y)
        y1 = Math.max(y1, y)
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1])
          if (j >= 0 && mark[j] && !seen[j]) (seen[j] = 1), stack.push(j)
      }
      const len = Math.max(x1 - x0, y1 - y0) + 1
      const cx = (x0 + x1) / 2
      const cy = (y0 + y1) / 2
      if (boxes.some((b) => cx > b.x0 && cx < b.x1 && cy > b.y0 && cy < b.y1 && len < b.w * 0.6)) for (const i of comp) mark[i] = 0
      // The model marks the middle of a tear; the torn paper on both sides is much wider.
      else if (len >= Math.max(w, h) * 0.1) for (const i of comp) mark[i] = 2
    }
    const tears = dilate(Uint8Array.from(mark, (v) => (v === 2 ? 1 : 0)), w, h, Math.round(SCRATCH_LONG / 90))
    for (let i = 0; i < w * h; i++) if (tears[i]) mark[i] = 1
    const big = await sharp(Buffer.from(mark.map((v) => (v ? 255 : 0))), { raw: { width: w, height: h, channels: 1 } })
      .resize(W, H, { fit: 'fill' })
      .extractChannel(0)
      .raw()
      .toBuffer()
    // Grow a little so the fill also covers the torn paper edges beside the mark.
    return dilate(Uint8Array.from(big, (v) => (v > 64 ? 1 : 0)), W, H, Math.max(2, Math.round(f * 1.5)))
  }

  /** Scratches and dust found on an old photo, as a mask PNG (painted pixels opaque). */
  async findScratches(input: Buffer): Promise<{ png: Buffer; count: number }> {
    const src = await this.decode(input)
    const { W, H } = src
    const r = Math.max(2, Math.round(Math.max(W, H) / 500))
    const gray = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } }).removeAlpha().greyscale().raw().toBuffer()
    const faces = await this.faces(src)
    this.stage('正在查找划痕和污点')
    const m = findScratches(gray, W, H, r, faces)
    // Big tears and creases are too wide for the line finder; the AI model finds those.
    if (existsSync(join(this.modelsDir, SCRATCH_DET))) {
      const tears = await this.findTears(gray, W, H, faces)
      for (let i = 0; i < W * H; i++) if (tears[i]) m[i] = 1
    }
    const out = Buffer.alloc(W * H * 4)
    let count = 0
    for (let i = 0; i < W * H; i++)
      if (m[i]) {
        out[i * 4] = 255
        out[i * 4 + 1] = 61
        out[i * 4 + 2] = 113
        out[i * 4 + 3] = 255
        count++
      }
    return { png: await sharp(out, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer(), count }
  }

  /**
   * Fill `mask` (1 = fill) with LaMa at full resolution, 512 px tiles at a time, so thin
   * scratches spread over a big photo stay sharp. Alters `rgba` in place.
   */
  private async fillTiles(rgba: Buffer, W: number, H: number, mask: Uint8Array, onProgress?: Progress): Promise<void> {
    const T = LAMA_SIZE
    const step = T - 96
    const tiles: [number, number][] = []
    for (let ty = 0; ty < H; ty += step) {
      for (let tx = 0; tx < W; tx += step) {
        const x0 = Math.max(0, Math.min(tx, W - T))
        const y0 = Math.max(0, Math.min(ty, H - T))
        let hit = false
        for (let y = y0 + 48; y < Math.min(H, y0 + T - 48) && !hit; y++)
          for (let x = x0 + 48; x < Math.min(W, x0 + T - 48); x++) if (mask[y * W + x]) ((hit = true), (x = W))
        // Tiles at the picture edge also own their outer 48 px.
        if (!hit && (x0 === 0 || y0 === 0 || x0 + T >= W || y0 + T >= H)) {
          for (let y = y0; y < Math.min(H, y0 + T) && !hit; y++)
            for (let x = x0; x < Math.min(W, x0 + T); x++) if (mask[y * W + x]) ((hit = true), (x = W))
        }
        if (hit) tiles.push([x0, y0])
        if (tx + T >= W) break
      }
      if (ty + T >= H) break
    }
    const sess = await this.session('lama.onnx', false)
    this.stage('正在修补划痕')
    const plane = T * T
    let done = 0
    for (const [x0, y0] of tiles) {
      const tw = Math.min(T, W)
      const th = Math.min(T, H)
      const imgT = new Float32Array(3 * plane)
      const maskT = new Float32Array(plane)
      // Small pictures are padded by edge copies up to the model size.
      for (let v = 0; v < T; v++) {
        for (let u = 0; u < T; u++) {
          const x = x0 + Math.min(u, tw - 1)
          const y = y0 + Math.min(v, th - 1)
          const i = y * W + x
          const o = v * T + u
          for (let c = 0; c < 3; c++) imgT[c * plane + o] = rgba[i * 4 + c] / 255
          maskT[o] = mask[i]
        }
      }
      const out = await sess.run({
        image: new ort.Tensor('float32', imgT, [1, 3, T, T]),
        mask: new ort.Tensor('float32', maskT, [1, 1, T, T])
      })
      const res = out[sess.outputNames[0]].data as Float32Array
      // LaMa drifts a little towards grey on toned photos, which the colour fix later blows up.
      // Measure the gap at the mask's edge (known neighbour vs fill) and spread it inside.
      const R = 6
      const n = tw * th
      const diff = [new Float32Array(n), new Float32Array(n), new Float32Array(n)]
      const cnt = new Float32Array(n)
      for (let v = 0; v < th; v++) {
        for (let u = 0; u < tw; u++) {
          const i = (y0 + v) * W + x0 + u
          if (!mask[i]) continue
          const acc = [0, 0, 0]
          let k = 0
          for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const uu = u + du
            const vv = v + dv
            if (uu < 0 || vv < 0 || uu >= tw || vv >= th) continue
            const j = (y0 + vv) * W + x0 + uu
            if (mask[j]) continue
            for (let c = 0; c < 3; c++) acc[c] += rgba[j * 4 + c]
            k++
          }
          if (!k) continue
          const o = v * T + u
          for (let c = 0; c < 3; c++) diff[c][v * tw + u] = acc[c] / k - res[c * plane + o]
          cnt[v * tw + u] = 1
        }
      }
      const blur = (a: Float32Array): Float32Array => {
        const t = new Float32Array(n)
        const b = new Float32Array(n)
        for (let v = 0; v < th; v++) {
          let s = 0
          for (let u = -R; u < tw; u++) {
            if (u + R < tw) s += a[v * tw + u + R]
            if (u - R - 1 >= 0) s -= a[v * tw + u - R - 1]
            if (u >= 0) t[v * tw + u] = s
          }
        }
        for (let u = 0; u < tw; u++) {
          let s = 0
          for (let v = -R; v < th; v++) {
            if (v + R < th) s += t[(v + R) * tw + u]
            if (v - R - 1 >= 0) s -= t[(v - R - 1) * tw + u]
            if (v >= 0) b[v * tw + u] = s
          }
        }
        return b
      }
      const cb = blur(cnt)
      const db = diff.map(blur)
      for (let v = 0; v < th; v++) {
        for (let u = 0; u < tw; u++) {
          const i = (y0 + v) * W + x0 + u
          if (!mask[i]) continue
          const o = v * T + u
          const q = v * tw + u
          for (let c = 0; c < 3; c++) {
            const fix = cb[q] > 0 ? db[c][q] / cb[q] : 0
            rgba[i * 4 + c] = Math.max(0, Math.min(255, Math.round(res[c * plane + o] + fix)))
          }
        }
      }
      // Later tiles see the filled pixels as context.
      done++
      onProgress?.((100 * done) / tiles.length)
    }
  }

  /**
   * Repair an old photo: fill scratches (`maskPng`, painted = fill), fix faded colours, enlarge,
   * then redraw the faces. Each step is optional.
   */
  async restorePhoto(
    input: Buffer,
    maskPng: Buffer | null,
    opts: RestoreOptions,
    onProgress?: Progress
  ): Promise<{ png: Buffer; faces: number }> {
    const src = await this.decode(input)
    let W = src.W
    let H = src.H
    let rgba = Buffer.from(src.rgba)
    const steps = [!!maskPng, opts.color, opts.scale > 1, opts.face].filter(Boolean).length || 1
    let step = 0
    const part = (p: number) => onProgress?.(((step + p / 100) / steps) * 100)
    if (maskPng) {
      const a = await sharp(maskPng).ensureAlpha().extractChannel(3).resize(W, H, { fit: 'fill' }).raw().toBuffer()
      const m = new Uint8Array(W * H)
      let any = false
      for (let i = 0; i < W * H; i++) if (a[i] > 127) (m[i] = 1), (any = true)
      if (any) await this.fillTiles(rgba, W, H, m, part)
      step++
    }
    if (opts.color) {
      this.stage('正在校正颜色')
      autoColor(rgba, W, H)
      step++
    }
    if (opts.scale > 1) {
      const png = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 1 }).toBuffer()
      const up = await sharp(await this.upscale(png, { model: 'photo', scale: opts.scale as 2 | 4 }, part)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      rgba = up.data
      W = up.info.width
      H = up.info.height
      step++
    }
    let faces = 0
    if (opts.face) faces = await this.restoreFaces(`restore:${randomUUID()}`, rgba, W, H, null, opts.faceStrength, part)
    const png = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: PNG_FAST }).toBuffer()
    return { png, faces }
  }

  private faceRestoreModel(): string | null {
    return existsSync(join(this.modelsDir, FACE_RESTORE)) ? FACE_RESTORE : null
  }

  // Finds lines of text (titles, captions, watermarks). Boxes are in image pixels.
  async detectText(input: Buffer): Promise<TextBox[]> {
    const src = await this.decode(input)
    const { W, H } = src
    const k = Math.min(1, 960 / Math.max(W, H))
    const w = Math.max(32, Math.round((W * k) / 32) * 32)
    const h = Math.max(32, Math.round((H * k) / 32) * 32)
    const raw = await sharp(src.rgba, { raw: { width: W, height: H, channels: 4 } })
      .removeAlpha()
      .resize(w, h, { fit: 'fill' })
      .raw()
      .toBuffer()
    const plane = w * h
    const t = new Float32Array(3 * plane)
    // PaddleOCR models take BGR.
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) t[c * plane + i] = (raw[i * 3 + (2 - c)] / 255 - IMAGENET_MEAN[c]) / IMAGENET_STD[c]
    }
    const sess = await this.session(OCR_DET, false)
    this.stage('正在识别文字')
    const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, h, w]) })
    const prob = out[sess.outputNames[0]].data as Float32Array
    return textBoxes(prob, w, h, W / w, H / h, W, H)
  }

  // mask: PNG of the same size; painted pixels (alpha > 0) mark the area to remove.
  async inpaint(input: Buffer, maskPng: Buffer): Promise<Buffer> {
    const orig = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const W = orig.info.width
    const H = orig.info.height

    // Grow the mask a few pixels so edges of watermarks/objects are fully covered.
    const grow = Math.max(3, Math.round(Math.max(W, H) / 400))
    const mask = await sharp(maskPng)
      .ensureAlpha()
      .extractChannel(3)
      .resize(W, H, { fit: 'fill' })
      .blur(grow)
      .threshold(8)
      .extractChannel(0)
      .raw()
      .toBuffer()

    let x0 = W
    let y0 = H
    let x1 = -1
    let y1 = -1
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (mask[y * W + x] > 127) {
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (y < y0) y0 = y
          if (y > y1) y1 = y
        }
      }
    }
    if (x1 < 0) return input

    // Crop a square region around the mask with context, so detail stays sharp on large images.
    const bw = x1 - x0 + 1
    const bh = y1 - y0 + 1
    const side = Math.max(LAMA_SIZE, Math.round(Math.max(bw, bh) * 1.8))
    const cw = Math.min(W, side)
    const ch = Math.min(H, side)
    const cx = Math.min(Math.max(0, Math.round(x0 + bw / 2 - cw / 2)), W - cw)
    const cy = Math.min(Math.max(0, Math.round(y0 + bh / 2 - ch / 2)), H - ch)

    const rgbaImg = sharp(orig.data, { raw: { width: W, height: H, channels: 4 } })
    const crop = await rgbaImg
      .clone()
      .extract({ left: cx, top: cy, width: cw, height: ch })
      .removeAlpha()
      .resize(LAMA_SIZE, LAMA_SIZE, { fit: 'fill', kernel: 'lanczos3' })
      .raw()
      .toBuffer()
    const cropMask = await sharp(mask, { raw: { width: W, height: H, channels: 1 } })
      .extract({ left: cx, top: cy, width: cw, height: ch })
      .resize(LAMA_SIZE, LAMA_SIZE, { fit: 'fill' })
      .extractChannel(0)
      .raw()
      .toBuffer()

    const plane = LAMA_SIZE * LAMA_SIZE
    const imgT = new Float32Array(3 * plane)
    const maskT = new Float32Array(plane)
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) imgT[c * plane + i] = crop[i * 3 + c] / 255
      maskT[i] = cropMask[i] > 127 ? 1 : 0
    }

    const sess = await this.session('lama.onnx', false)
    this.stage('正在补全画面')
    const out = await sess.run({
      image: new ort.Tensor('float32', imgT, [1, 3, LAMA_SIZE, LAMA_SIZE]),
      mask: new ort.Tensor('float32', maskT, [1, 1, LAMA_SIZE, LAMA_SIZE])
    })
    const res = out[sess.outputNames[0]].data as Float32Array
    // LaMa-ONNX outputs pixel values in 0..255.
    const rgb = Buffer.alloc(plane * 3)
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) {
        rgb[i * 3 + c] = Math.max(0, Math.min(255, Math.round(res[c * plane + i])))
      }
    }
    const filled = await sharp(rgb, { raw: { width: LAMA_SIZE, height: LAMA_SIZE, channels: 3 } })
      .resize(cw, ch, { fit: 'fill', kernel: 'lanczos3' })
      .raw()
      .toBuffer()

    // Soft edge so the patch blends in.
    const feather = await sharp(mask, { raw: { width: W, height: H, channels: 1 } })
      .extract({ left: cx, top: cy, width: cw, height: ch })
      .blur(Math.max(1, grow / 2))
      .extractChannel(0)
      .raw()
      .toBuffer()

    const outBuf = Buffer.from(orig.data)
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const a = feather[y * cw + x] / 255
        if (a <= 0) continue
        const o = ((cy + y) * W + (cx + x)) * 4
        const f = (y * cw + x) * 3
        for (let c = 0; c < 3; c++) outBuf[o + c] = Math.round(outBuf[o + c] * (1 - a) + filled[f + c] * a)
      }
    }
    return sharp(outBuf, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: PNG_FAST }).toBuffer()
  }

  private esrganExe(): string {
    return join(this.binDir, 'realesrgan', process.platform === 'win32' ? 'realesrgan-ncnn-vulkan.exe' : 'realesrgan-ncnn-vulkan')
  }

  /** Upscale, then (with `face`) redraw faces sharp with the face model, mixed in at 70 %. */
  async upscalePhoto(input: Buffer, opts: { model: UpscaleModel; scale: 2 | 4; face?: boolean }, onProgress?: Progress): Promise<Buffer> {
    const face = !!opts.face && opts.model === 'photo' && !!this.faceRestoreModel()
    const up = await this.upscale(input, opts, face ? (p) => onProgress?.(p * 0.85) : onProgress)
    if (!face) return up
    const { data, info } = await sharp(up).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const n = await this.restoreFaces(`up:${randomUUID()}`, data, info.width, info.height, null, 0.7, (p) => onProgress?.(85 + p * 0.15))
    if (!n) return up
    return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png({ compressionLevel: PNG_FAST }).toBuffer()
  }

  async upscale(input: Buffer, opts: { model: UpscaleModel; scale: 2 | 4 }, onProgress?: Progress): Promise<Buffer> {
    const exe = this.esrganExe()
    if (!existsSync(exe)) throw new Error(MISSING)
    this.stage('正在放大')
    const dir = join(tmpdir(), 'pixelforge')
    mkdirSync(dir, { recursive: true })
    const id = randomUUID()
    const inPath = join(dir, `${id}-in.png`)
    const outPath = join(dir, `${id}-out.png`)
    const meta = await sharp(input).metadata()
    const W = meta.width!
    const H = meta.height!
    const plan = upscalePlan(opts.model, opts.scale, W * H)
    const src = plan.halveInput
      ? sharp(input).resize(Math.round(W / 2), Math.round(H / 2), { kernel: 'lanczos3' })
      : sharp(input)
    writeFileSync(inPath, await src.png({ compressionLevel: 1 }).toBuffer())
    const { name, modelScale } = plan
    try {
      await new Promise<void>((resolve, reject) => {
        const p = spawn(exe, ['-i', inPath, '-o', outPath, '-n', name, '-s', String(modelScale), '-f', 'png', '-m', join(this.binDir, 'realesrgan', 'models')], {
          cwd: join(this.binDir, 'realesrgan'),
          windowsHide: true
        })
        children.add(p)
        p.on('exit', () => children.delete(p))
        let log = ''
        const onData = (d: Buffer) => {
          const s = d.toString()
          log += s
          const m = s.match(/(\d+(?:\.\d+)?)%/g)
          if (m && onProgress) onProgress(parseFloat(m[m.length - 1]))
        }
        p.stderr.on('data', onData)
        p.stdout.on('data', onData)
        p.on('error', reject)
        p.on('close', (code) => {
          if (code === 0 && existsSync(outPath)) resolve()
          else {
            console.error('upscaler failed', code, log.slice(-300))
            reject(new Error(/vk|vulkan|gpu/i.test(log) ? '这台电脑的显卡不支持高清放大，请更新显卡驱动后再试' : '高清放大失败，可能是内存或显存不够，请换小一点的图片再试'))
          }
        })
      })
      let out = readFileSync(outPath)
      const got = await sharp(out).metadata()
      const tw = W * opts.scale
      const th = H * opts.scale
      if (got.width !== tw || got.height !== th) {
        out = await sharp(out).resize(tw, th, { kernel: 'lanczos3', fit: 'fill' }).png({ compressionLevel: PNG_FAST }).toBuffer()
      }
      return out
    } finally {
      rmSync(inPath, { force: true })
      rmSync(outPath, { force: true })
    }
  }
}

// Photo 4× costs roughly 11 s per input megapixel on a laptop GPU. For 2× on large photos we
// halve the input and run 4×: same output size, a quarter of the work, and no giant 4× file.
// Small photos keep the full-resolution 4× pass, where the extra detail is worth the time.
const HALVE_ABOVE_PIXELS = 2_000_000

export function upscalePlan(
  model: UpscaleModel,
  scale: 2 | 4,
  pixels: number
): { name: string; modelScale: 2 | 4; halveInput: boolean } {
  if (model === 'anime') {
    return scale === 2
      ? { name: 'realesr-animevideov3-x2', modelScale: 2, halveInput: false }
      : { name: 'realesrgan-x4plus-anime', modelScale: 4, halveInput: false }
  }
  return { name: 'realesrgan-x4plus', modelScale: 4, halveInput: scale === 2 && pixels > HALVE_ABOVE_PIXELS }
}

// Paint one brush stroke into the alpha: keep makes it opaque, remove clears it.
// Each segment is a capsule of radius size/2 with a 1px antialiased edge.
export function applyStroke(alpha: Uint8Array, W: number, H: number, s: RefineStroke): void {
  const r = Math.max(0.5, s.size / 2)
  const n = s.pts.length >> 1
  if (n === 0) return
  // Coverage is collected over the stroke's bounding box, then merged once.
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity
  for (let k = 0; k < n; k++) {
    bx0 = Math.min(bx0, s.pts[2 * k]); bx1 = Math.max(bx1, s.pts[2 * k])
    by0 = Math.min(by0, s.pts[2 * k + 1]); by1 = Math.max(by1, s.pts[2 * k + 1])
  }
  const X0 = Math.max(0, Math.floor(bx0 - r - 1))
  const Y0 = Math.max(0, Math.floor(by0 - r - 1))
  const X1 = Math.min(W - 1, Math.ceil(bx1 + r + 1))
  const Y1 = Math.min(H - 1, Math.ceil(by1 + r + 1))
  if (X1 < X0 || Y1 < Y0) return
  const bw = X1 - X0 + 1
  const cov = new Uint8Array(bw * (Y1 - Y0 + 1))
  for (let k = 0; k < Math.max(1, n - 1); k++) {
    const ax = s.pts[2 * k]
    const ay = s.pts[2 * k + 1]
    const ex2 = n > 1 ? s.pts[2 * k + 2] : ax
    const ey2 = n > 1 ? s.pts[2 * k + 3] : ay
    const dx = ex2 - ax
    const dy = ey2 - ay
    const len2 = dx * dx + dy * dy
    const x0 = Math.max(X0, Math.floor(Math.min(ax, ex2) - r - 1))
    const x1 = Math.min(X1, Math.ceil(Math.max(ax, ex2) + r + 1))
    const y0 = Math.max(Y0, Math.floor(Math.min(ay, ey2) - r - 1))
    const y1 = Math.min(Y1, Math.ceil(Math.max(ay, ey2) + r + 1))
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5
      const row = (y - Y0) * bw - X0
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5
        let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const qx = px - (ax + t * dx)
        const qy = py - (ay + t * dy)
        const c = r + 0.5 - Math.sqrt(qx * qx + qy * qy)
        if (c <= 0) continue
        const v = c >= 1 ? 255 : Math.round(c * 255)
        if (v > cov[row + x]) cov[row + x] = v
      }
    }
  }
  for (let y = Y0; y <= Y1; y++) {
    const row = (y - Y0) * bw
    for (let x = X0; x <= X1; x++) {
      const v = cov[row + x - X0]
      if (!v) continue
      const i = y * W + x
      alpha[i] = s.keep ? Math.max(alpha[i], v) : Math.min(alpha[i], 255 - v)
    }
  }
}

// Blend one SAM mask (256x256 logits over the whole image) into a full-size alpha.
// Only the area around the mask is touched, so this stays fast on large images.
export function applySamMask(alpha: Uint8Array, W: number, H: number, logits: Float32Array, keep: boolean): void {
  const M = SAM_MASK
  let c0 = M
  let r0 = M
  let c1 = -1
  let r1 = -1
  for (let r = 0; r < M; r++) {
    for (let c = 0; c < M; c++) {
      if (logits[r * M + c] > -4) {
        if (c < c0) c0 = c
        if (c > c1) c1 = c
        if (r < r0) r0 = r
        if (r > r1) r1 = r
      }
    }
  }
  if (c1 < 0) return
  const x0 = Math.max(0, Math.floor(((c0 - 1) * W) / M))
  const x1 = Math.min(W, Math.ceil(((c1 + 2) * W) / M))
  const y0 = Math.max(0, Math.floor(((r0 - 1) * H) / M))
  const y1 = Math.min(H, Math.ceil(((r1 + 2) * H) / M))
  const sx = M / W
  const sy = M / H
  for (let y = y0; y < y1; y++) {
    const v = Math.min(M - 1, Math.max(0, (y + 0.5) * sy - 0.5))
    const ra = Math.floor(v)
    const rb = Math.min(M - 1, ra + 1)
    const fy = v - ra
    for (let x = x0; x < x1; x++) {
      const u = Math.min(M - 1, Math.max(0, (x + 0.5) * sx - 0.5))
      const ca = Math.floor(u)
      const cb = Math.min(M - 1, ca + 1)
      const fx = u - ca
      const l =
        (logits[ra * M + ca] * (1 - fx) + logits[ra * M + cb] * fx) * (1 - fy) +
        (logits[rb * M + ca] * (1 - fx) + logits[rb * M + cb] * fx) * fy
      // Hard mask with a thin antialiased edge. A soft sigmoid leaves a faint haze over areas
      // SAM is unsure about.
      const s = l <= -0.5 ? 0 : l >= 0.5 ? 255 : Math.round((l + 0.5) * 255)
      const i = y * W + x
      if (keep) {
        if (s > alpha[i]) alpha[i] = s
      } else if (255 - s < alpha[i]) alpha[i] = 255 - s
    }
  }
}

// DB post-process for the PP-OCR probability map: threshold, connected regions, score filter,
// then grow each box the way PaddleOCR's "unclip" does (ratio 1.5).
export function textBoxes(prob: Float32Array, w: number, h: number, sx: number, sy: number, W: number, H: number): TextBox[] {
  const seen = new Uint8Array(w * h)
  const stack: number[] = []
  const boxes: TextBox[] = []
  const visit = (j: number) => {
    if (!seen[j] && prob[j] > 0.3) {
      seen[j] = 1
      stack.push(j)
    }
  }
  for (let i = 0; i < w * h; i++) {
    if (prob[i] <= 0.3 || seen[i]) continue
    let x0 = w
    let y0 = h
    let x1 = -1
    let y1 = -1
    let sum = 0
    let cnt = 0
    seen[i] = 1
    stack.push(i)
    while (stack.length) {
      const j = stack.pop()!
      const x = j % w
      const y = (j - x) / w
      sum += prob[j]
      cnt++
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      if (x > 0) visit(j - 1)
      if (x < w - 1) visit(j + 1)
      if (y > 0) visit(j - w)
      if (y < h - 1) visit(j + w)
    }
    const bw = x1 - x0 + 1
    const bh = y1 - y0 + 1
    if (Math.min(bw, bh) < 3 || sum / cnt < 0.6) continue
    const d = (bw * bh * 1.5) / (2 * (bw + bh))
    const bx0 = Math.max(0, Math.round((x0 - d) * sx))
    const by0 = Math.max(0, Math.round((y0 - d) * sy))
    const bx1 = Math.min(W, Math.round((x1 + 1 + d) * sx))
    const by1 = Math.min(H, Math.round((y1 + 1 + d) * sy))
    boxes.push({ x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0, score: Math.round((sum / cnt) * 100) / 100 })
  }
  return boxes
}
