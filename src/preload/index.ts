import { contextBridge, ipcRenderer, webUtils } from 'electron'

export interface LoadedImage {
  name: string
  path: string
  data: Uint8Array
  width: number
  height: number
  /** Set when the picture was too big for this computer and was shrunk on opening. */
  reduced?: { from: number; to: number }
}

// An encoded file made by the size tool; exported byte for byte.
export interface SizedFile {
  data: Uint8Array
  ext: 'jpg' | 'png' | 'webp' | 'svg'
  bytes: number
  width: number
  height: number
  quality: number
  scale: number
  padded: number
  ok: boolean
  note?: string
}

type Pt = [number, number]

// The person cut out for an ID photo (levelled), plus where the face is in it.
export interface IdPrep {
  data: Uint8Array
  width: number
  height: number
  face: { x: number; y: number; w: number; h: number; score: number; eyeL: Pt; eyeR: Pt; nose: Pt; mouthL: Pt; mouthR: Pt }
  crown: number
  crownGuessed: boolean
  chin: number
  angle: number
  shortBottom: boolean
  faces: number
}

export interface RestoreOptions {
  color: boolean
  face: boolean
  /** 0…1: how much of the redrawn face replaces the original. */
  faceStrength: number
  scale: 1 | 2 | 4
}

export interface ImageResult {
  data: Uint8Array
  width: number
  height: number
  file?: SizedFile
  /** Set by the vector tool. photoLike: so many shapes that the picture is probably a photo. */
  vector?: { paths: number; colors: number; photoLike: boolean }
}

export interface VectorOptions {
  mode: 'color' | 'bw'
  /** 2–64, or 0 for the picture's main colours. */
  colors: number
  detail: number
  smooth: number
  straight: boolean
}

export interface FitSizeOptions {
  format: 'jpg' | 'png' | 'webp'
  minBytes: number
  maxBytes: number
  background?: string
}

export type ScanMode = 'original' | 'enhance' | 'gray' | 'bw'

export interface ScanOptions {
  /** Page corners in image pixels: tl, tr, br, bl as [x0, y0, x1, y1, ...]. */
  quad: number[]
  deskew: boolean
  mode: ScanMode
}

export interface Hardware {
  tier: 'ok' | 'low' | 'unsupported'
  ramGB: number
  freeGB: number
  cores: number
  reasons: string[]
  limits: { maxPixels: number; maxOutPixels: number; maxModels: number }
}

export interface AppInfo {
  device: 'gpu' | 'cpu'
  version: string
  models: Record<string, boolean>
  hw: Hardware
  /** Set when free memory is low right now. */
  memory: string | null
}

export interface RefinePoint {
  kind?: 'point'
  x: number
  y: number
  keep: boolean
}

// Freehand brush stroke in image pixels; `pts` is a flat [x0, y0, x1, y1, ...] list.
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

const api = {
  platform: process.platform,
  info: (): Promise<AppInfo> => ipcRenderer.invoke('app:info'),
  initialFile: (): Promise<string | null> => ipcRenderer.invoke('app:initialFile'),
  openImage: (): Promise<LoadedImage | null> => ipcRenderer.invoke('file:open'),
  pickOpen: (): Promise<string | null> => ipcRenderer.invoke('file:pickOpen'),
  openPath: (path: string): Promise<LoadedImage> => ipcRenderer.invoke('file:openPath', path),
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  pickSave: (suggested: string): Promise<string | null> => ipcRenderer.invoke('file:pickSave', suggested),
  writeImage: (data: Uint8Array, path: string): Promise<string> => ipcRenderer.invoke('file:write', data, path),
  cancel: (): Promise<void> => ipcRenderer.invoke('task:cancel'),
  saveRaw: (data: Uint8Array, suggested: string, ext: string): Promise<string | null> =>
    ipcRenderer.invoke('file:saveRaw', data, suggested, ext),
  fitSize: (data: Uint8Array, opts: FitSizeOptions): Promise<ImageResult> => ipcRenderer.invoke('img:fitSize', data, opts),
  vectorize: (data: Uint8Array, opts: VectorOptions): Promise<ImageResult> => ipcRenderer.invoke('img:vectorize', data, opts),
  detectDocument: (data: Uint8Array): Promise<{ quad: number[]; found: boolean }> =>
    ipcRenderer.invoke('img:detectDocument', data),
  scan: (data: Uint8Array, opts: ScanOptions): Promise<ImageResult & { angle: number }> =>
    ipcRenderer.invoke('img:scan', data, opts),
  reveal: (path: string): Promise<void> => ipcRenderer.invoke('file:reveal', path),
  removeBg: (data: Uint8Array, opts: { model: string; background: string | null }): Promise<ImageResult> =>
    ipcRenderer.invoke('ai:removeBg', data, opts),
  refine: (data: Uint8Array, opts: { model: string; background: string | null }, ops: RefineOp[]): Promise<ImageResult> =>
    ipcRenderer.invoke('ai:refine', data, opts, ops),
  detectText: (data: Uint8Array): Promise<TextBox[]> => ipcRenderer.invoke('ai:detectText', data),
  idPrepare: (data: Uint8Array): Promise<IdPrep> => ipcRenderer.invoke('ai:idPrepare', data),
  faces: (data: Uint8Array): Promise<{ x: number; y: number; w: number; h: number }[]> => ipcRenderer.invoke('ai:faces', data),
  demosaic: (data: Uint8Array, mask: Uint8Array | null): Promise<ImageResult & { block: number }> =>
    ipcRenderer.invoke('ai:demosaic', data, mask),
  scratches: (data: Uint8Array): Promise<{ data: Uint8Array; count: number }> => ipcRenderer.invoke('ai:scratches', data),
  restore: (data: Uint8Array, mask: Uint8Array | null, opts: RestoreOptions): Promise<ImageResult & { faces: number }> =>
    ipcRenderer.invoke('ai:restore', data, mask, opts),
  inpaint: (data: Uint8Array, mask: Uint8Array): Promise<ImageResult> => ipcRenderer.invoke('ai:inpaint', data, mask),
  upscale: (data: Uint8Array, opts: { model: string; scale: 2 | 4; face?: boolean }): Promise<ImageResult> =>
    ipcRenderer.invoke('ai:upscale', data, opts),
  warmup: (kind: string): Promise<void> => ipcRenderer.invoke('ai:warmup', kind),
  onProgress: (cb: (pct: number) => void): (() => void) => {
    const h = (_: unknown, p: number) => cb(p)
    ipcRenderer.on('task:progress', h)
    return () => ipcRenderer.removeListener('task:progress', h)
  },
  /** A file opened from Finder while the app is running (Mac). */
  onOpenRequest: (cb: (path: string) => void): (() => void) => {
    const h = (_: unknown, p: string) => cb(p)
    ipcRenderer.on('file:openRequest', h)
    return () => ipcRenderer.removeListener('file:openRequest', h)
  },
  /** Short name of the step the engine is on, such as "正在识别主体". */
  onStage: (cb: (stage: string) => void): (() => void) => {
    const h = (_: unknown, s: string) => cb(s)
    ipcRenderer.on('task:stage', h)
    return () => ipcRenderer.removeListener('task:stage', h)
  }
}

export type Api = typeof api
contextBridge.exposeInMainWorld('api', api)
