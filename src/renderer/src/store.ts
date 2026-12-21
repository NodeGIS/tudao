import { create } from 'zustand'
import { MOSAIC_DEFAULTS, type MosaicOptions } from './mosaic'
import { WM_DEFAULTS, loadLogo, wmReady, type WmOptions } from './watermark'
import { work } from './work'
import { ID_DEFAULTS, idOutSize, idPreset, type IdOptions } from './idphoto'
import type { AppInfo, IdPrep, ImageResult, LoadedImage, RefineOp, ScanMode, SizedFile, TextBox, VectorOptions } from '../../preload'
import { clearMask } from './mask'

import { LOOKS, type Look } from './looks'
import { NO_EDIT, aspectRatio, centeredRect, flipCrop, oriented, rotateCrop, swapAspect, type Aspect, type EditParams, type Rot } from './edit'

export type Tool = 'edit' | 'scan' | 'cutout' | 'idphoto' | 'watermark' | 'mosaic' | 'erase' | 'restore' | 'upscale' | 'size' | 'vector'

/** Old photo repair settings. `faceStrength` is 0…100. */
export interface RestoreSettings {
  scratch: boolean
  color: boolean
  face: boolean
  faceStrength: number
  scale: 1 | 2 | 4
}
const RESTORE_DEFAULTS: RestoreSettings = { scratch: true, color: true, face: true, faceStrength: 80, scale: 2 }
export type MattingModel = 'birefnet' | 'isnet' | 'human'
export type CanvasBg = 'dark' | 'grey' | 'white' | 'black'

export interface Entry {
  id: number
  label: string
  data: Uint8Array
  url: string
  /** Small preview for the filmstrip, made in the background (absent until ready). */
  thumb?: string
  width: number
  height: number
  // Set on size-tool and vector results: the exact file to export, and the step it was made from.
  file?: SizedFile & { from: number }
  /** Set on vector results. */
  vector?: { paths: number; colors: number; photoLike: boolean }
}

export interface Recent {
  path: string
  name: string
  thumb: string
  width: number
  height: number
}

interface Busy {
  label: string
  progress: number | null
  start: number
  // Quick tasks only show the overlay if they turn out slow.
  quiet?: boolean
  /** The step the engine is on, in plain words. */
  stage?: string
  /** Shows a cancel button (AI work in the engine process can be stopped). */
  cancelable?: boolean
}

// Refine state for the latest cutout: clicks (SAM) and brush strokes, in the order made.
// They apply to the entry `resultId`; the matte comes from `sourceId` run through the same model.
export interface Refine {
  sourceId: number
  cutoutId: number
  resultId: number | null
  opts: { model: MattingModel; background: string | null }
  ops: RefineOp[]
}

export interface DetectedText extends TextBox {
  on: boolean
}

/** A button in a popup. `run` is called after the popup closes. */
export interface DialogAction {
  label: string
  primary?: boolean
  run?: () => void
}

// Two kinds of popup: 提示 (info: something happened, or good to know) and 警告 (warn: something
// went wrong, can't be done, or needs care). Shown one at a time, in order.
export interface Dialog {
  id: number
  kind: 'info' | 'warn'
  title: string
  text: string
  list?: string[]
  actions: DialogAction[]
  /** Called when closed with Esc or the close button instead of a button. */
  onDismiss?: () => void
}

interface State {
  info: AppInfo | null
  name: string
  history: Entry[]
  index: number
  tool: Tool
  busy: Busy | null
  dialogs: Dialog[]
  lastRun: { label: string; ms: number } | null
  compare: boolean
  zoom: number
  pan: { x: number; y: number }
  pointer: { x: number; y: number } | null
  fitToken: number
  zoomRequest: { value: number; token: number } | null
  canvasBg: CanvasBg
  brush: number
  watermarkMode: 'rect' | 'brush'
  // Watermark tool: remove one (AI fill) or add one (text / logo).
  wmTab: 'remove' | 'add'
  // Mosaic tool: add one, or take one off (AI rebuild, or plain fill).
  mosaicTab: 'add' | 'remove'
  mosaic: MosaicOptions
  mosaicFix: 'restore' | 'erase'
  restore: RestoreSettings
  /** Welcome card shown while no image is open (can be closed). */
  welcome: boolean
  wm: WmOptions
  maskDirty: boolean
  matting: { model: MattingModel; background: string | null }
  upscale: { model: 'photo' | 'anime'; scale: 2 | 4; face: boolean }
  // Size tool inputs, in KB as typed ('' = no limit).
  sizing: { format: 'jpg' | 'png' | 'webp'; minKB: string; maxKB: string }
  vector: VectorOptions
  recent: Recent[]
  refine: Refine | null
  refineMode: 'click' | 'brush'
  // Text found on the image with id `entryId`; boxes marked `on` are removed with the watermark mask.
  texts: { entryId: number; boxes: DetectedText[] } | null
  // Pending edit-tool changes for the image with id `entryId` (shown as a live preview until applied).
  edit: { entryId: number; p: EditParams } | null
  // Page corners (tl, tr, br, bl) found on / set for the image with id `entryId`.
  scan: { entryId: number; quad: number[]; found: boolean } | null
  scanOpts: { mode: ScanMode; deskew: boolean }
  // Scan tool: a document, or an ID card copy (front and back on one A4).
  scanTab: 'doc' | 'id'
  idCopy: { front: CardSide | null; back: CardSide | null; mode: 'original' | 'enhance' | 'gray'; note: string }
  // ID photo: the person cut out of the image with id `entryId` (or why that failed).
  idPrep: { entryId: number; prep: IdPrep | null; error?: string } | null
  idOpts: IdOptions
  // ID photos made here: result entry id -> the entry it was made from.
  idResults: Record<number, number>
}

let nextId = 1

/** One side of a card for the ID copy (kept apart from the history). */
export interface CardSide {
  data: Uint8Array
  url: string
  name: string
}

const WM_KEY = 'pf.watermark'
const RESTORE_KEY = 'pf.restore'
function readRestore(): RestoreSettings {
  try {
    return { ...RESTORE_DEFAULTS, ...JSON.parse(localStorage.getItem(RESTORE_KEY) || '{}') }
  } catch {
    return { ...RESTORE_DEFAULTS }
  }
}

export function setRestore(patch: Partial<RestoreSettings>): void {
  const restore = { ...get().restore, ...patch }
  set({ restore })
  try {
    localStorage.setItem(RESTORE_KEY, JSON.stringify(restore))
  } catch {
    /* settings just won't persist */
  }
}

const VECTOR_KEY = 'pf.vector'
export const VECTOR_DEFAULTS: VectorOptions = { mode: 'color', colors: 0, detail: 60, smooth: 50, straight: false }
function readVector(): VectorOptions {
  try {
    return { ...VECTOR_DEFAULTS, ...JSON.parse(localStorage.getItem(VECTOR_KEY) || '{}') }
  } catch {
    return { ...VECTOR_DEFAULTS }
  }
}

export function setVector(patch: Partial<VectorOptions>): void {
  const vector = { ...get().vector, ...patch }
  set({ vector })
  try {
    localStorage.setItem(VECTOR_KEY, JSON.stringify(vector))
  } catch {
    /* settings just won't persist */
  }
}

const MOSAIC_KEY = 'pf.mosaic'
function readMosaic(): MosaicOptions {
  try {
    return { ...MOSAIC_DEFAULTS, ...JSON.parse(localStorage.getItem(MOSAIC_KEY) || '{}') }
  } catch {
    return { ...MOSAIC_DEFAULTS }
  }
}

export function setMosaic(patch: Partial<MosaicOptions>): void {
  const mosaic = { ...get().mosaic, ...patch }
  set({ mosaic })
  try {
    localStorage.setItem(MOSAIC_KEY, JSON.stringify(mosaic))
  } catch {
    /* settings just won't persist */
  }
}

function readWm(): WmOptions {
  try {
    return { ...WM_DEFAULTS, ...JSON.parse(localStorage.getItem(WM_KEY) || '{}') }
  } catch {
    return { ...WM_DEFAULTS }
  }
}

const ID_KEY = 'pf.idphoto'
function readIdOpts(): IdOptions {
  try {
    return { ...ID_DEFAULTS, ...JSON.parse(localStorage.getItem(ID_KEY) || '{}') }
  } catch {
    return { ...ID_DEFAULTS }
  }
}

const RECENT_KEY = 'pf.recent'
function readRecent(): Recent[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')
  } catch {
    return []
  }
}
function writeRecent(list: Recent[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list))
  } catch {
    /* storage unavailable: recent list just won't persist */
  }
}

export const useStore = create<State>(() => ({
  info: null,
  name: '',
  history: [],
  index: -1,
  tool: 'edit',
  busy: null,
  dialogs: [],
  lastRun: null,
  compare: false,
  zoom: 1,
  pan: { x: 0, y: 0 },
  pointer: null,
  fitToken: 0,
  zoomRequest: null,
  canvasBg: 'dark',
  brush: 40,
  watermarkMode: 'rect',
  wmTab: 'remove',
  mosaicTab: 'add',
  mosaic: readMosaic(),
  mosaicFix: 'restore',
  restore: readRestore(),
  welcome: true,
  wm: readWm(),
  maskDirty: false,
  matting: { model: 'birefnet', background: null },
  upscale: { model: 'photo', scale: 4, face: true },
  sizing: { format: 'jpg', minKB: '', maxKB: '500' },
  vector: readVector(),
  recent: readRecent(),
  refine: null,
  refineMode: 'click',
  texts: null,
  edit: null,
  scan: null,
  scanOpts: { mode: 'enhance', deskew: true },
  scanTab: 'doc',
  idCopy: { front: null, back: null, mode: 'original', note: '' },
  idPrep: null,
  idOpts: readIdOpts(),
  idResults: {}
}))

const set = useStore.setState
const get = useStore.getState

function makeEntry(label: string, img: ImageResult, from?: number): Entry {
  const data = img.data
  const url = URL.createObjectURL(new Blob([data], { type: 'image/png' }))
  const file = img.file && from != null ? { ...img.file, from } : undefined
  const vector = from != null ? img.vector : undefined
  // The filmstrip shows a small copy: decoding the full picture for each step would stall the window.
  work('thumb', [data, 160])
    .then((thumb) => set({ history: get().history.map((x) => (x.data === data ? { ...x, thumb } : x)) }))
    .catch(() => {})
  return { id: nextId++, label, data, url, width: img.width, height: img.height, file, vector }
}

export const current = (): Entry | null => {
  const s = get()
  return s.history[s.index] ?? null
}

export function notify(
  kind: Dialog['kind'],
  text: string,
  more: { title?: string; list?: string[]; actions?: DialogAction[]; onDismiss?: () => void } = {}
): void {
  const list = get().dialogs
  // The same message twice in a row says nothing new.
  if (list.some((d) => d.text === text)) return
  const title = more.title ?? (kind === 'info' ? '提示' : '警告')
  const actions = more.actions ?? [{ label: kind === 'info' ? '好' : '知道了', primary: true }]
  set({ dialogs: [...list, { id: nextId++, kind, title, text, list: more.list, actions, onDismiss: more.onDismiss }] })
}

/** A question with two answers; resolves true for `yes`. */
export function ask(kind: Dialog['kind'], title: string, text: string, yes: string, no = '取消'): Promise<boolean> {
  return new Promise((resolve) =>
    notify(kind, text, {
      title,
      actions: [
        { label: no, run: () => resolve(false) },
        { label: yes, primary: true, run: () => resolve(true) }
      ],
      onDismiss: () => resolve(false)
    })
  )
}

export function closeDialog(id: number, action?: DialogAction): void {
  const d = get().dialogs.find((x) => x.id === id)
  set({ dialogs: get().dialogs.filter((x) => x.id !== id) })
  if (!d) return
  if (action) action.run?.()
  else d.onDismiss?.()
}

const exported = (text: string, path: string) =>
  notify('info', text, {
    title: '导出完成',
    actions: [
      { label: '在文件夹中显示', run: () => window.api.reveal(path) },
      { label: '好', primary: true }
    ]
  })

export function loadImage(name: string, img: ImageResult): Entry {
  get().history.forEach((e) => URL.revokeObjectURL(e.url))
  const entry = makeEntry('原图', img)
  set({
    name,
    history: [entry],
    index: 0,
    compare: false,
    maskDirty: false,
    lastRun: null,
    refine: null,
    texts: null,
    edit: null,
    fitToken: get().fitToken + 1
  })
  return entry
}

async function addRecent(path: string, name: string, e: Entry): Promise<void> {
  const thumb = await work('thumb', [e.data, 160]).catch(() => '')
  const list = [{ path, name, thumb, width: e.width, height: e.height }, ...get().recent.filter((r) => r.path !== path)].slice(0, 8)
  set({ recent: list })
  writeRecent(list)
}

export function forgetRecent(path: string): void {
  const list = get().recent.filter((r) => r.path !== path)
  set({ recent: list })
  writeRecent(list)
}

export function pushResult(label: string, img: ImageResult, from?: number): Entry {
  const s = get()
  const kept = s.history.slice(0, s.index + 1)
  s.history.slice(s.index + 1).forEach((e) => URL.revokeObjectURL(e.url))
  const prev = kept[kept.length - 1]
  const sizeChanged = !prev || prev.width !== img.width || prev.height !== img.height
  const entry = makeEntry(label, img, from)
  set({
    history: [...kept, entry],
    index: kept.length,
    maskDirty: false,
    fitToken: sizeChanged ? s.fitToken + 1 : s.fitToken
  })
  return entry
}

// Swap the current step's image without adding a history step (same size).
function replaceCurrent(img: ImageResult): Entry {
  const s = get()
  const old = s.history[s.index]
  URL.revokeObjectURL(old.url)
  const entry = { ...makeEntry(old.label, img), id: old.id }
  const history = s.history.slice()
  history[s.index] = entry
  set({ history })
  return entry
}

// Whether clicks on the canvas currently refine the cutout.
export function refineActive(s: { refine: Refine | null; history: Entry[]; index: number }): boolean {
  const r = s.refine
  const id = s.history[s.index]?.id
  return !!r && (id === r.cutoutId || id === r.resultId)
}

// Shared empty list so selectors return a stable value.
const NONE: never[] = []

// Refine steps behind the image on screen: only on the refined result itself.
export function refineOps(s: { refine: Refine | null; history: Entry[]; index: number }): RefineOp[] {
  const r = s.refine
  return r && r.resultId != null && s.history[s.index]?.id === r.resultId ? r.ops : NONE
}

async function runRefine(ops: RefineOp[]): Promise<void> {
  const s = get()
  const r = s.refine
  if (!r) return
  const src = s.history.find((e) => e.id === r.sourceId)
  if (!src) return
  const onResult = s.history[s.index]?.id === r.resultId
  if (ops.length === 0) {
    // Back to the plain cutout.
    const i = s.history.findIndex((e) => e.id === r.cutoutId)
    if (onResult && i >= 0) {
      s.history.slice(i + 1).forEach((e) => URL.revokeObjectURL(e.url))
      set({ history: s.history.slice(0, i + 1), index: i, refine: { ...r, ops: [], resultId: null } })
    }
    return
  }
  await runTask(
    '正在修正抠图',
    async () => {
      const img = await window.api.refine(src.data, r.opts, ops)
      const now = get()
      const entry = now.history[now.index]?.id === r.resultId ? replaceCurrent(img) : pushResult('修正抠图', img)
      set({ refine: { ...r, ops, resultId: entry.id } })
    },
    undefined,
    true
  )
}

/** Turn the cut-out on screen into a finished look (product shot, blurred background, sticker). */
export async function applyLook(look: Look): Promise<void> {
  const s = get()
  const r = s.refine
  if (!r || !refineActive(s)) return
  const src = s.history.find((e) => e.id === r.sourceId)
  const cur = current()
  if (!src || !cur) return
  const name = LOOKS.find((l) => l.id === look)!.name
  await runTask(
    `正在生成${name}`,
    async () => {
      // The look needs the transparent cut-out, whatever background was picked.
      const cut = r.opts.background === null ? cur.data : (await window.api.refine(src.data, { ...r.opts, background: null }, r.ops)).data
      pushResult(name, await work('look', [look, cut, src.data]))
    },
    'look'
  )
}

export async function addRefineOp(op: RefineOp): Promise<void> {
  const s = get()
  if (!refineActive(s) || s.busy) return
  try {
    await runRefine([...refineOps(s), op])
  } finally {
    // The stroke preview has been replaced by the real result.
    if (op.kind === 'stroke') clearMask()
  }
}

export function undoRefineStep(): void {
  const s = get()
  const ops = refineOps(s)
  if (ops.length) runRefine(ops.slice(0, -1))
}

export function clearRefine(): void {
  runRefine([])
}

// Small text near an edge is most likely a watermark; titles and body text are left alone.
function likelyWatermark(b: TextBox, W: number, H: number): boolean {
  const cx = b.x + b.w / 2
  const cy = b.y + b.h / 2
  const small = b.h <= Math.min(W, H) * 0.06
  const nearEdge = cy < H * 0.2 || cy > H * 0.8 || cx < W * 0.15 || cx > W * 0.85
  return small && nearEdge
}

export async function detectText(): Promise<void> {
  const e = current()
  if (!e) return
  await runTask(
    '正在识别文字',
    async () => {
      const boxes = await window.api.detectText(e.data)
      set({ texts: { entryId: e.id, boxes: boxes.map((b) => ({ ...b, on: likelyWatermark(b, e.width, e.height) })) } })
      if (boxes.length === 0) notify('info', '没有找到文字')
    },
    undefined,
    true
  )
}

// Text boxes for the image on screen (empty when detection ran on another step).
export function currentTexts(s: { texts: State['texts']; history: Entry[]; index: number }): DetectedText[] {
  return s.texts && s.texts.entryId === s.history[s.index]?.id ? s.texts.boxes : NONE
}

export function toggleText(i: number): void {
  const t = get().texts
  if (!t) return
  set({ texts: { ...t, boxes: t.boxes.map((b, j) => (j === i ? { ...b, on: !b.on } : b)) } })
}

export function setAllTexts(on: boolean): void {
  const t = get().texts
  if (!t) return
  set({ texts: { ...t, boxes: t.boxes.map((b) => ({ ...b, on })) } })
}

export function jumpTo(i: number): void {
  const s = get()
  if (i < 0 || i >= s.history.length || i === s.index) return
  const sizeChanged = s.history[i].width !== s.history[s.index].width
  set({ index: i, maskDirty: false, fitToken: sizeChanged ? s.fitToken + 1 : s.fitToken })
}

export const undo = (): void => jumpTo(get().index - 1)
export const redo = (): void => jumpTo(get().index + 1)

const CANCELLED = '已取消'

// Turns any failure into a sentence a non-technical user can act on. Our own messages are already
// plain Chinese and pass through; system and library errors (English) are translated or replaced.
export function errorText(e: unknown): string {
  const raw = (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  if (/ENOSPC/.test(raw)) return '磁盘空间不够，请清理磁盘后再试'
  if (/EACCES|EPERM|EBUSY/.test(raw)) return '无法写入这个位置，文件可能正被其他程序打开。请关闭它或换个文件夹再试'
  if (/ENOENT/.test(raw)) return '找不到这个文件，它可能已被移动或删除'
  if (/alloc|out of memory|OOM/i.test(raw)) return '电脑内存不够，请关闭其他程序，或换一张小一点的图片再试'
  if (/pixel limit|too large|exceeds/i.test(raw)) return '图片太大，这台电脑处理不了，请先缩小图片'
  const words = raw.replace(/AI|PNG|JPG|JPEG|WebP|GB|MB|KB|A4/g, '')
  if (/[一-龥]/.test(raw) && !/[A-Za-z]{3,}/.test(words)) return raw
  if (/unsupported image|input buffer|corrupt|vips|decod/i.test(raw)) return '无法读取这张图片，文件可能已损坏，或格式不支持'
  console.error(raw)
  return '处理没有成功，请再试一次。如果一直不行，请重启软件'
}

// Runs an AI task with the busy overlay; records how long it took.
// Quick tasks (quiet) and work outside the AI engine can't be cancelled; the rest can.
export async function runTask(label: string, fn: () => Promise<void>, record?: string, quiet = false, cancelable = !quiet): Promise<boolean> {
  if (get().busy) return false
  const start = Date.now()
  set({ busy: { label, progress: null, start, quiet, cancelable } })
  try {
    await fn()
    if (record) set({ lastRun: { label: record, ms: Date.now() - start } })
    return true
  } catch (e) {
    const text = errorText(e)
    // Cancelling was the user's own action; the overlay closing is answer enough.
    if (text !== CANCELLED) notify('warn', text, { title: '没有完成' })
    return false
  } finally {
    set({ busy: null })
  }
}

export function cancelTask(): void {
  const b = get().busy
  if (b?.cancelable) {
    set({ busy: { ...b, stage: '正在取消…', cancelable: false } })
    window.api.cancel()
  }
}

export function setProgress(p: number): void {
  const b = get().busy
  if (b) set({ busy: { ...b, progress: p } })
}

export function setStage(stage: string): void {
  const b = get().busy
  if (b && b.stage !== '正在取消…') set({ busy: { ...b, stage } })
}

const wan = (px: number) => `${Math.round(px / 1e4)} 万`

function opened(img: LoadedImage): void {
  const e = loadImage(img.name, img)
  addRecent(img.path, img.name, e)
  if (img.reduced)
    notify('warn', `这张图片有 ${wan(img.reduced.from)}像素，超出这台电脑能流畅处理的大小，已缩小到 ${wan(img.reduced.to)}像素。原图文件不会改动。`, {
      title: '图片已缩小'
    })
}

export async function openFromDialog(): Promise<void> {
  try {
    const path = await window.api.pickOpen()
    if (path) await openFromPath(path)
  } catch (e) {
    notify('warn', errorText(e), { title: '没有完成' })
  }
}

export async function openFromPath(path: string): Promise<void> {
  const ok = await runTask('正在打开图片', async () => opened(await window.api.openPath(path)), undefined, true, false)
  if (!ok && get().recent.some((r) => r.path === path)) forgetRecent(path)
}

export const formatBytes = (n: number): string =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`

// Size tool: always works from the step the last size result was made from, so re-running
// with new limits doesn't compress an already compressed image again.
export async function runFitSize(): Promise<void> {
  const s = get()
  const cur = current()
  if (!cur) return
  const srcIndex = cur.file && !cur.vector ? s.history.findIndex((e) => e.id === cur.file!.from) : s.index
  const src = s.history[srcIndex] ?? cur
  const { format, minKB, maxKB } = s.sizing
  const kb = (v: string) => Math.round((Number(v) || 0) * 1024)
  await runTask(
    '正在调整体积',
    async () => {
      const r = await window.api.fitSize(src.data, { format, minBytes: kb(minKB), maxBytes: kb(maxKB) })
      if (srcIndex >= 0 && srcIndex !== get().index) set({ index: srcIndex })
      pushResult(`${format.toUpperCase()} ${formatBytes(r.file!.bytes)}`, r, src.id)
      if (!r.file!.ok) notify('warn', r.file!.note ?? '没能达到目标体积', { title: '没能达到目标体积' })
    },
    'size'
  )
}

// Vector tool: like the size tool, always traces the step the last vector was made from.
// `again` re-runs quietly after a settings change (the overlay shows only if it is slow).
export async function runVectorize(again = false): Promise<void> {
  const s = get()
  const cur = current()
  if (!cur) return
  if (again && !cur.vector) return
  const srcIndex = cur.vector ? s.history.findIndex((e) => e.id === cur.file!.from) : s.index
  const src = s.history[srcIndex] ?? cur
  const opts = s.vector
  await runTask(
    '正在转换矢量图',
    async () => {
      const r = await window.api.vectorize(src.data, opts)
      if (srcIndex >= 0 && srcIndex !== get().index) set({ index: srcIndex })
      pushResult(`矢量 ${r.vector!.paths} 个形状`, r, src.id)
      if (r.vector!.photoLike && !again)
        notify('info', '这张图细节很多，像是照片。矢量图适合标志、图标、线稿和文字，照片转出来文件大、不够精细。可以把颜色数量调少、细节调低，或者换黑白模式。', {
          title: '这张图不太适合转矢量'
        })
    },
    'vector',
    again,
    true
  )
}

export async function exportCurrent(): Promise<void> {
  const e = current()
  if (!e) return
  const base = get().name.replace(/\.[^.]+$/, '') || 'image'
  if (e.file && e.vector) {
    const path = await window.api.saveRaw(e.file.data, `${base}.svg`, 'svg')
    if (path) exported(`已导出 SVG 矢量图（${formatBytes(e.file.bytes)}）。`, path)
    return
  }
  if (e.file) {
    const path = await window.api.saveRaw(e.file.data, `${base}_${Math.round(e.file.bytes / 1024)}KB.${e.file.ext}`, e.file.ext)
    if (path) exported(`已导出 ${formatBytes(e.file.bytes)}。`, path)
    return
  }
  const suffix = get().idResults[e.id] ? '_' + e.label.replace(/\s+/g, '_') : get().index > 0 ? '_edited' : ''
  const path = await window.api.pickSave(`${base}${suffix}.png`)
  if (!path) return
  await runTask('正在导出', async () => {
    await window.api.writeImage(e.data, path)
    exported('图片已导出。', path)
  }, undefined, true, false)
}

// ---------- Edit tool ----------

type EditView = { tool: Tool; edit: State['edit']; history: Entry[]; index: number; idPrep: State['idPrep']; idOpts: IdOptions }

// Pending edit for the image on screen (the shared NO_EDIT object when there is none).
export function editParams(s: EditView): EditParams {
  return s.edit && s.edit.entryId === s.history[s.index]?.id ? s.edit.p : NO_EDIT
}

// Size the image is shown at: rotated by the pending edit while the edit tool is open.
export function viewW(s: EditView): number {
  const e = s.history[s.index]
  if (!e) return 0
  if (s.tool === 'idphoto' && currentIdPrep(s)?.prep) return idOutSize(s.idOpts).w
  return s.tool === 'edit' ? oriented(e.width, e.height, editParams(s).rot).w : e.width
}
export function viewH(s: EditView): number {
  const e = s.history[s.index]
  if (!e) return 0
  if (s.tool === 'idphoto' && currentIdPrep(s)?.prep) return idOutSize(s.idOpts).h
  return s.tool === 'edit' ? oriented(e.width, e.height, editParams(s).rot).h : e.height
}

export function setEdit(patch: Partial<EditParams>): void {
  const s = get()
  const e = s.history[s.index]
  if (!e) return
  set({ edit: { entryId: e.id, p: { ...editParams(s), ...patch } } })
}

export function rotateEdit(dir: 1 | -1): void {
  const s = get()
  const e = s.history[s.index]
  if (!e) return
  const p = editParams(s)
  const o = oriented(e.width, e.height, p.rot)
  // The flip is applied after the quarter turn, so with one flip on the turn runs the other way.
  const turn = p.flipH !== p.flipV ? -dir : dir
  setEdit({
    rot: ((((p.rot + turn * 90) % 360) + 360) % 360) as Rot,
    crop: rotateCrop(p.crop, dir, o.w, o.h),
    aspect: swapAspect(p.aspect)
  })
  set({ fitToken: s.fitToken + 1 })
}

export function flipEdit(horiz: boolean): void {
  const s = get()
  const e = s.history[s.index]
  if (!e) return
  const p = editParams(s)
  const o = oriented(e.width, e.height, p.rot)
  const crop = flipCrop(p.crop, horiz, o.w, o.h)
  setEdit(horiz ? { flipH: !p.flipH, crop } : { flipV: !p.flipV, crop })
}

export function setAspect(aspect: Aspect): void {
  const s = get()
  const e = s.history[s.index]
  if (!e) return
  const p = editParams(s)
  const o = oriented(e.width, e.height, p.rot)
  const r = aspectRatio(aspect, o.w, o.h)
  setEdit({ aspect, crop: r ? centeredRect(r, o.w, o.h) : p.crop })
}

export function resetEdit(): void {
  const s = get()
  const rotated = editParams(s).rot !== 0
  set({ edit: null, fitToken: rotated ? s.fitToken + 1 : s.fitToken })
}

export async function applyEdit(): Promise<void> {
  const e = current()
  if (!e) return
  const p = editParams(get())
  await runTask(
    '正在应用编辑',
    async () => {
      const r = await work('edit', [e.data, e.width, e.height, p])
      set({ edit: null })
      pushResult('编辑', r)
    },
    'edit',
    true
  )
}

// ---------- scan tool ----------

const fullQuad = (e: Entry): number[] => [0, 0, e.width, 0, e.width, e.height, 0, e.height]

/** Page corners for the image on screen, or null while not detected yet. */
export function currentScan(s: { scan: State['scan']; history: Entry[]; index: number }): State['scan'] {
  return s.scan && s.scan.entryId === s.history[s.index]?.id ? s.scan : null
}

let detecting = 0
export async function detectScan(force = false): Promise<void> {
  const e = current()
  if (!e || (!force && currentScan(get())) || detecting === e.id) return
  detecting = e.id
  try {
    await runTask(
      '正在查找文件边缘',
      async () => {
        const r = await window.api.detectDocument(e.data).catch(() => ({ quad: fullQuad(e), found: false }))
        set({ scan: { entryId: e.id, quad: r.quad, found: r.found } })
        if (force && !r.found) notify('info', '没有找到明显的文件边缘，将处理整张图。可以拖动四个角点手动调整。')
      },
      undefined,
      true
    )
  } finally {
    detecting = 0
  }
}

export function setScanQuad(quad: number[]): void {
  const sc = get().scan
  if (sc) set({ scan: { ...sc, quad, found: false } })
}

export function fullScanQuad(): void {
  const e = current()
  if (e) set({ scan: { entryId: e.id, quad: fullQuad(e), found: false } })
}

export async function runScan(): Promise<void> {
  const e = current()
  if (!e) return
  const quad = currentScan(get())?.quad ?? fullQuad(e)
  const { mode, deskew } = get().scanOpts
  await runTask(
    '正在处理扫描件',
    async () => {
      const r = await window.api.scan(e.data, { quad, mode, deskew })
      pushResult('扫描', r)
      if (r.angle) notify('info', `已修正倾斜 ${Math.abs(r.angle).toFixed(1)}°。`)
    },
    'scan'
  )
}

// ---------- ID card copy ----------

export function setIdCopySide(side: 'front' | 'back', v: { data: Uint8Array; name: string } | null): void {
  const o = get().idCopy
  const old = o[side]
  if (old) URL.revokeObjectURL(old.url)
  const card = v ? { ...v, url: URL.createObjectURL(new Blob([v.data as BlobPart])) } : null
  set({ idCopy: { ...o, [side]: card } })
}

export async function pickIdCopySide(side: 'front' | 'back'): Promise<void> {
  try {
    const img = await window.api.openImage()
    if (img) setIdCopySide(side, { data: img.data, name: img.name })
  } catch (e) {
    notify('warn', errorText(e), { title: '没有完成' })
  }
}

/** Find the card in a photo, flatten it, and tidy its colours. */
async function flattenCard(data: Uint8Array, mode: ScanMode): Promise<ImageResult & { found: boolean }> {
  const det = await window.api.detectDocument(data).catch(() => null)
  let quad = det?.found ? det.quad : null
  if (!quad) {
    // No clear edges: the picture is probably cropped to the card already.
    const bmp = await createImageBitmap(new Blob([data as BlobPart]))
    quad = [0, 0, bmp.width, 0, bmp.width, bmp.height, 0, bmp.height]
    bmp.close()
  }
  return { ...(await window.api.scan(data, { quad, deskew: false, mode })), found: !!det?.found }
}

export async function runIdCopy(): Promise<void> {
  const { front, back, mode, note } = get().idCopy
  if (!front) return
  await runTask(
    '正在生成复印件',
    async () => {
      const f = await flattenCard(front.data, mode)
      const b = back ? await flattenCard(back.data, mode) : null
      pushResult('证件复印', await work('idcopy', [f, b, note]))
      notify('info', '已排好 A4 复印件。导出后打印时请选「实际大小」，不要选「适合页面」。', { title: '复印件已生成' })
    },
    'idcopy'
  )
}

// ---------- add watermark ----------

export function setWm(patch: Partial<WmOptions>): void {
  const wm = { ...get().wm, ...patch }
  set({ wm })
  try {
    localStorage.setItem(WM_KEY, JSON.stringify(wm))
  } catch {
    /* storage unavailable or logo too big to keep: settings just won't persist */
  }
}

export async function pickWmLogo(file: File): Promise<void> {
  // Kept as a data URL so the logo is still there next time the app opens.
  const url = await new Promise<string>((res, rej) => {
    const fr = new FileReader()
    fr.onload = () => res(String(fr.result))
    fr.onerror = () => rej(fr.error)
    fr.readAsDataURL(file)
  })
  try {
    const img = await loadLogo(url)
    setWm({ kind: 'image', logo: { url, name: file.name, width: img.naturalWidth, height: img.naturalHeight } })
  } catch {
    notify('warn', '无法读取这张图片，请换一个 PNG 或 JPG 文件')
  }
}

export async function applyWatermark(): Promise<void> {
  const e = current()
  const o = get().wm
  if (!e || !wmReady(o)) return
  await runTask(
    '正在添加水印',
    async () => {
      const logo = o.kind === 'image' && o.logo ? await createImageBitmap(await loadLogo(o.logo.url)) : null
      const r = await work('watermark', [e.data, e.width, e.height, o, logo], logo ? [logo] : [])
      pushResult('加水印', r)
    },
    'addwm',
    true
  )
}

// ---------- ID photo ----------

/** The prepared person for the image on screen, or null while not prepared yet. */
export function currentIdPrep(s: { idPrep: State['idPrep']; history: Entry[]; index: number }): State['idPrep'] {
  return s.idPrep && s.idPrep.entryId === s.history[s.index]?.id ? s.idPrep : null
}

let preparing = 0
export async function prepareIdPhoto(force = false): Promise<void> {
  const s = get()
  const e = current()
  // A finished ID photo is shown as it is; it isn't a source for another one.
  if (!e || s.idResults[e.id] || (!force && currentIdPrep(s)) || preparing === e.id) return
  preparing = e.id
  try {
    await runTask(
      '正在识别人脸、抠出人像',
      async () => {
        try {
          const prep = await window.api.idPrepare(e.data)
          set({ idPrep: { entryId: e.id, prep }, fitToken: get().fitToken + 1 })
          const notes: string[] = []
          if (prep.faces > 1) notes.push(`照片里有 ${prep.faces} 张脸，已选最大的一张。用单人照片效果最好。`)
          if (prep.shortBottom) notes.push('照片在下巴下方裁得较紧，肩膀会自动补齐。用带肩膀的半身照效果更好。')
          if (notes.length === 1) notify('info', notes[0])
          else if (notes.length) notify('info', '人像已准备好，有两点需要留意：', { list: notes })
        } catch (err) {
          const error = errorText(err)
          set({ idPrep: { entryId: e.id, prep: null, error } })
          notify('warn', error, { title: '没能识别人像' })
        }
      },
      'idprep'
    )
  } finally {
    preparing = 0
  }
}

export function setIdOpts(patch: Partial<IdOptions>): void {
  const before = get().idOpts
  const idOpts = { ...before, ...patch }
  const resized = idOutSize(before).w !== idOutSize(idOpts).w || idOutSize(before).h !== idOutSize(idOpts).h
  set({ idOpts, fitToken: resized ? get().fitToken + 1 : get().fitToken })
  try {
    localStorage.setItem(ID_KEY, JSON.stringify(idOpts))
  } catch {
    /* storage unavailable: settings just won't persist */
  }
}

export async function applyIdPhoto(): Promise<void> {
  const s = get()
  const e = current()
  const prep = currentIdPrep(s)?.prep
  if (!e || !prep) return
  const o = s.idOpts
  await runTask(
    '正在生成证件照',
    async () => {
      const r = await work('idphoto', [prep, o])
      const out = pushResult(`证件照 ${idPreset(o.preset).label.split(' ')[0]}${o.sheet ? ' 排版' : ''}`, r)
      set({ idResults: { ...get().idResults, [out.id]: e.id } })
    },
    'idphoto',
    true
  )
}

/** From a finished ID photo back to the picture it was made from, to change settings. */
export function backToIdSource(): void {
  const s = get()
  const e = current()
  const from = e ? s.idResults[e.id] : undefined
  const i = s.history.findIndex((h) => h.id === from)
  if (i >= 0) jumpTo(i)
}

// Entering or leaving the ID photo tool changes what the canvas shows, so fit it again.
useStore.subscribe((s, prev) => {
  if (s.tool !== prev.tool && (s.tool === 'idphoto' || prev.tool === 'idphoto') && currentIdPrep(s)?.prep) {
    set({ fitToken: s.fitToken + 1 })
  }
})
