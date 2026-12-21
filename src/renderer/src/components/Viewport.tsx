import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefinePoint } from '../../../preload'
import { addRefineOp, currentIdPrep, currentScan, currentTexts, editParams, setScanQuad, setWm, refineActive, refineOps, setEdit, toggleText, useStore, viewH, viewW, type Entry } from '../store'
import { bindMask } from '../mask'
import { drawIdOutput, personBitmap, type IdOptions } from '../idphoto'
import type { IdPrep } from '../../../preload'
import { drawWatermark, loadLogo, wmCentre, type WmOptions } from '../watermark'
import {
  WARMTH_FILTER_ID,
  aspectRatio,
  drawGeometry,
  filterString,
  hasGeometry,
  moveCrop,
  oriented,
  previewBitmap,
  resizeCrop,
  warmthMatrix,
  type EditParams,
  type Handle,
  type Rect
} from '../edit'

type Pt = { x: number; y: number }
type Drag =
  | { mode: 'pan'; sx: number; sy: number; px: number; py: number; button: number; moved: boolean }
  | { mode: 'paint'; last: Pt }
  | { mode: 'stroke'; last: Pt; keep: boolean; size: number; pts: number[] }
  | { mode: 'rect'; start: Pt }
  | { mode: 'split' }
  | { mode: 'crop-new'; start: Pt; sx: number; sy: number; moved: boolean }
  | { mode: 'crop-resize'; handle: Handle }
  | { mode: 'crop-move'; start: Pt; rect: Rect }
  | { mode: 'corner'; i: number; dx: number; dy: number }
  | { mode: 'wm'; start: Pt; cx: number; cy: number }

const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

// Rotated / flipped / straightened preview, drawn from a downscaled copy of the image.
function EditCanvas({ entry, p, filter }: { entry: Entry; p: EditParams; filter: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let live = true
    previewBitmap(entry.url, entry.data, entry.width, entry.height).then((bmp) => {
      const cv = ref.current
      if (!live || !cv) return
      const o = oriented(bmp.width, bmp.height, p.rot)
      cv.width = o.w
      cv.height = o.h
      const ctx = cv.getContext('2d')!
      ctx.imageSmoothingQuality = 'high'
      drawGeometry(ctx, bmp, p, bmp.width, bmp.height)
    })
    return () => {
      live = false
    }
  }, [entry.url, p.rot, p.flipH, p.flipV, p.angle])
  return <canvas ref={ref} className="edit-preview" style={{ filter }} />
}

// Live preview of the watermark being added, drawn at screen resolution over the picture.
function WatermarkCanvas({ entry, o, width, height }: { entry: Entry; o: WmOptions; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [logo, setLogo] = useState<HTMLImageElement | null>(null)
  const logoUrl = o.kind === 'image' ? o.logo?.url : undefined
  useEffect(() => {
    let live = true
    setLogo(null)
    if (logoUrl) loadLogo(logoUrl).then((img) => live && setLogo(img))
    return () => {
      live = false
    }
  }, [logoUrl])
  // Canvas pixels: on-screen size × device pixels, never more than the picture itself.
  const k = Math.min(1, (width * (window.devicePixelRatio || 1)) / entry.width)
  const cw = Math.max(1, Math.round(entry.width * k))
  const ch = Math.max(1, Math.round(entry.height * k))
  useEffect(() => {
    const cv = ref.current
    if (!cv) return
    cv.width = cw
    cv.height = ch
    const ctx = cv.getContext('2d')!
    ctx.clearRect(0, 0, cw, ch)
    drawWatermark(ctx, cw, ch, o, logo)
  }, [o, logo, cw, ch])
  return <canvas ref={ref} className="wm-preview" style={{ width, height }} />
}

// ID photo preview: exactly what 生成证件照 will make (one photo or the print sheet).
function IdPhotoCanvas({ prep, o }: { prep: IdPrep; o: IdOptions }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [person, setPerson] = useState<ImageBitmap | null>(null)
  useEffect(() => {
    let live = true
    personBitmap(prep).then((b) => live && setPerson(b))
    return () => {
      live = false
    }
  }, [prep])
  useEffect(() => {
    const cv = ref.current
    if (!cv || !person) return
    // Sliders fire fast; draw once per frame at most.
    const id = requestAnimationFrame(() => {
      const out = drawIdOutput(person, prep, o)
      cv.width = out.width
      cv.height = out.height
      cv.getContext('2d')!.drawImage(out, 0, 0)
    })
    return () => cancelAnimationFrame(id)
  }, [person, prep, o])
  return <canvas ref={ref} className="id-preview" />
}

// The picture on screen switches only once the new one is decoded (off the window's thread), so a
// big result never holds up a frame. Until then the previous picture stays if it is the same size.
function useDecoded(entry: Entry | undefined): Entry | undefined {
  const [shown, setShown] = useState<{ e: Entry; img: HTMLImageElement } | null>(null)
  const url = entry?.url
  useEffect(() => {
    if (!entry) return setShown(null)
    let live = true
    const img = new Image()
    img.src = entry.url
    img
      .decode()
      .catch(() => {})
      .then(() => live && setShown({ e: entry, img }))
    return () => {
      live = false
    }
  }, [url])
  if (!entry || !shown) return undefined
  if (shown.e.url === entry.url) return entry
  return shown.e.width === entry.width && shown.e.height === entry.height ? shown.e : undefined
}

const MASK_COLOR = '#ff3d71'
const KEEP_COLOR = '#3ddc84'
const NONE: never[] = []
const setPan = (pan: Pt) => useStore.setState({ pan })

export function Viewport() {
  const entry = useStore((s) => s.history[s.index])
  const original = useStore((s) => s.history[0])
  const shown = useDecoded(entry)
  const tool = useStore((s) => s.tool)
  const compare = useStore((s) => s.compare)
  const zoom = useStore((s) => s.zoom)
  const pan = useStore((s) => s.pan)
  const fitToken = useStore((s) => s.fitToken)
  const zoomRequest = useStore((s) => s.zoomRequest)
  const brush = useStore((s) => s.brush)
  const watermarkMode = useStore((s) => s.watermarkMode)
  const busy = useStore((s) => s.busy)
  const canvasBg = useStore((s) => s.canvasBg)
  const refining = useStore((s) => s.tool === 'cutout' && refineActive(s))
  const refineMode = useStore((s) => (s.info?.models.sam === false ? 'brush' : s.refineMode))
  const ops = useStore((s) => (s.tool === 'cutout' ? refineOps(s) : NONE))
  const points = useMemo(() => ops.filter((o): o is RefinePoint => o.kind !== 'stroke'), [ops])
  const addingWm = useStore((s) => s.tool === 'watermark' && s.wmTab === 'add')
  const wm = useStore((s) => s.wm)
  const texts = useStore((s) => (s.tool === 'watermark' && s.wmTab === 'remove' ? currentTexts(s) : NONE))
  const editing = tool === 'edit'
  const idPrep = useStore((s) => (s.tool === 'idphoto' ? currentIdPrep(s)?.prep ?? null : null))
  const idOpts = useStore((s) => s.idOpts)
  const ep = useStore(editParams)
  const vw = useStore(viewW)
  const vh = useStore(viewH)
  const [cropDrag, setCropDrag] = useState(false)
  const scan = useStore((s) => (s.tool === 'scan' && s.scanTab === 'doc' ? currentScan(s) : null))
  const [cornerDrag, setCornerDrag] = useState(-1)

  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [cursor, setCursor] = useState<Pt | null>(null)
  const [rect, setRect] = useState<{ a: Pt; b: Pt } | null>(null)
  const [split, setSplit] = useState(50)
  const [spaceDown, setSpaceDown] = useState(false)
  const [panning, setPanning] = useState(false)
  const drag = useRef<Drag | null>(null)

  const view = useRef({ zoom, pan })
  view.current = { zoom, pan }

  const masking = tool === 'erase' || tool === 'restore' || tool === 'mosaic' || (tool === 'watermark' && !addingWm)
  const brushMode = tool === 'erase' || tool === 'restore' || ((tool === 'mosaic' || (tool === 'watermark' && !addingWm)) && watermarkMode === 'brush')
  const movingWm = addingWm && wm.layout === 'single' && !spaceDown
  // Painting keep/remove strokes over a cutout.
  const refineBrush = refining && refineMode === 'brush'
  const showBrush = (masking && brushMode) || refineBrush
  const showCompare = compare && !editing && !idPrep && original && entry && original.id !== entry.id
  const crop: Rect = ep.crop ?? { x: 0, y: 0, w: vw, h: vh }
  const ratio = aspectRatio(ep.aspect, vw, vh)

  // Fit image into view when a new image (or a new size) arrives. Leaves room for the floating toolbar.
  useLayoutEffect(() => {
    const w = wrapRef.current
    const s = useStore.getState()
    const iw = viewW(s)
    const ih = viewH(s)
    if (!w || !iw) return
    const W = w.clientWidth
    const H = w.clientHeight - 56
    // Small outputs (ID photos) may be shown above 100 % so they are easy to judge.
    const z = Math.min((W - 120) / iw, (H - 80) / ih, s.tool === 'idphoto' ? 2 : 1)
    useStore.setState({ zoom: z })
    setPan({ x: Math.round((W - iw * z) / 2), y: Math.round((H - ih * z) / 2) })
  }, [fitToken])

  const zoomAt = useCallback((nz: number, cx: number, cy: number) => {
    const { zoom: z, pan: p } = view.current
    nz = Math.min(32, Math.max(0.02, nz))
    setPan({ x: cx - ((cx - p.x) * nz) / z, y: cy - ((cy - p.y) * nz) / z })
    useStore.setState({ zoom: nz })
  }, [])

  useEffect(() => {
    if (!zoomRequest || !wrapRef.current) return
    zoomAt(zoomRequest.value, wrapRef.current.clientWidth / 2, wrapRef.current.clientHeight / 2)
  }, [zoomRequest, zoomAt])

  // Mouse wheel zoom around the cursor.
  useEffect(() => {
    const w = wrapRef.current
    if (!w) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = w.getBoundingClientRect()
      zoomAt(view.current.zoom * Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top)
    }
    w.addEventListener('wheel', onWheel, { passive: false })
    return () => w.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  // Space = temporary hand tool.
  useEffect(() => {
    const typing = (e: KeyboardEvent) => (e.target as HTMLElement)?.tagName === 'INPUT'
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !typing(e)) {
        e.preventDefault()
        setSpaceDown(true)
      }
    }
    const up = (e: KeyboardEvent) => e.code === 'Space' && setSpaceDown(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  // New history step: reset the mask canvas to the image size.
  useEffect(() => {
    const c = canvasRef.current
    if (!c || !entry) return
    c.width = entry.width
    c.height = entry.height
    useStore.setState({ maskDirty: false })
  }, [entry?.id])

  useEffect(() => {
    bindMask(canvasRef.current)
    return () => bindMask(null)
  }, [entry?.id])

  const toImage = (clientX: number, clientY: number): Pt => {
    const r = wrapRef.current!.getBoundingClientRect()
    const { zoom: z, pan: p } = view.current
    return { x: (clientX - r.left - p.x) / z, y: (clientY - r.top - p.y) / z }
  }

  const paint = (a: Pt, b: Pt, color = MASK_COLOR) => {
    const ctx = canvasRef.current?.getContext('2d')
    if (!ctx) return
    const w = brush / view.current.zoom
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineWidth = w
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    if (a.x === b.x && a.y === b.y) {
      ctx.arc(a.x, a.y, w / 2, 0, Math.PI * 2)
      ctx.fill()
    } else {
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
    }
    if (color === MASK_COLOR && !useStore.getState().maskDirty) useStore.setState({ maskDirty: true })
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (!entry || busy) return
    const target = e.target as HTMLElement
    wrapRef.current!.setPointerCapture(e.pointerId)
    if (target.dataset.handle) {
      drag.current = { mode: 'split' }
      return
    }
    if (refineBrush && !spaceDown && !showCompare && (e.button === 0 || e.button === 2)) {
      const p = toImage(e.clientX, e.clientY)
      const keep = e.button === 0
      drag.current = { mode: 'stroke', last: p, keep, size: brush / zoom, pts: [p.x, p.y] }
      paint(p, p, keep ? KEEP_COLOR : MASK_COLOR)
      return
    }
    // Scan tool: drag a page corner (offset kept so the corner doesn't jump to the pointer).
    if (scan && e.button === 0 && !spaceDown && !showCompare && target.dataset.corner) {
      const i = Number(target.dataset.corner)
      const p = toImage(e.clientX, e.clientY)
      drag.current = { mode: 'corner', i, dx: scan.quad[i * 2] - p.x, dy: scan.quad[i * 2 + 1] - p.y }
      setCornerDrag(i)
      return
    }
    // Adding a single watermark: drag it anywhere (it moves by the drag, so it doesn't jump).
    if (movingWm && !showCompare && e.button === 0) {
      const c = wmCentre(wm, entry.width, entry.height)
      drag.current = { mode: 'wm', start: toImage(e.clientX, e.clientY), cx: c.cx, cy: c.cy }
      return
    }
    if (editing && e.button === 0 && !spaceDown) {
      const p = toImage(e.clientX, e.clientY)
      const h = target.dataset.crop as Handle | undefined
      if (h) drag.current = { mode: 'crop-resize', handle: h }
      else if (ep.crop && p.x >= crop.x && p.y >= crop.y && p.x <= crop.x + crop.w && p.y <= crop.y + crop.h)
        drag.current = { mode: 'crop-move', start: p, rect: crop }
      else
        drag.current = {
          mode: 'crop-new',
          start: { x: Math.min(vw, Math.max(0, p.x)), y: Math.min(vh, Math.max(0, p.y)) },
          sx: e.clientX,
          sy: e.clientY,
          moved: false
        }
      setCropDrag(true)
      return
    }
    if (e.button === 1 || e.button === 2 || (e.button === 0 && (spaceDown || !masking || showCompare))) {
      drag.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y, button: e.button, moved: false }
      return
    }
    if (e.button !== 0) return
    const p = toImage(e.clientX, e.clientY)
    if (brushMode) {
      drag.current = { mode: 'paint', last: p }
      paint(p, p)
    } else {
      drag.current = { mode: 'rect', start: p }
      setRect({ a: p, b: p })
    }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const r = wrapRef.current!.getBoundingClientRect()
    setCursor({ x: e.clientX - r.left, y: e.clientY - r.top })
    useStore.setState({ pointer: toImage(e.clientX, e.clientY) })
    const d = drag.current
    if (!d) return
    if (d.mode === 'pan') {
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return
      if (!d.moved) setPanning(true)
      d.moved = true
      setPan({ x: d.px + e.clientX - d.sx, y: d.py + e.clientY - d.sy })
    } else if (d.mode === 'paint') {
      const p = toImage(e.clientX, e.clientY)
      paint(d.last, p)
      d.last = p
    } else if (d.mode === 'stroke') {
      const p = toImage(e.clientX, e.clientY)
      // Skip sub-pixel moves to keep the stroke list short.
      if (Math.hypot(p.x - d.last.x, p.y - d.last.y) < Math.max(1, d.size / 8)) return
      paint(d.last, p, d.keep ? KEEP_COLOR : MASK_COLOR)
      d.pts.push(p.x, p.y)
      d.last = p
    } else if (d.mode === 'crop-new') {
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return
      d.moved = true
      const p = toImage(e.clientX, e.clientY)
      const h = ((p.y < d.start.y ? 'n' : 's') + (p.x < d.start.x ? 'w' : 'e')) as Handle
      setEdit({ crop: resizeCrop({ ...d.start, w: 0, h: 0 }, h, p.x, p.y, vw, vh, ratio) })
    } else if (d.mode === 'crop-resize') {
      const p = toImage(e.clientX, e.clientY)
      setEdit({ crop: resizeCrop(crop, d.handle, p.x, p.y, vw, vh, ratio) })
    } else if (d.mode === 'crop-move') {
      const p = toImage(e.clientX, e.clientY)
      setEdit({ crop: moveCrop(d.rect, p.x - d.start.x, p.y - d.start.y, vw, vh) })
    } else if (d.mode === 'corner' && scan && entry) {
      const p = toImage(e.clientX, e.clientY)
      const q = scan.quad.slice()
      q[d.i * 2] = Math.round(Math.min(entry.width, Math.max(0, p.x + d.dx)))
      q[d.i * 2 + 1] = Math.round(Math.min(entry.height, Math.max(0, p.y + d.dy)))
      setScanQuad(q)
    } else if (d.mode === 'wm' && entry) {
      const p = toImage(e.clientX, e.clientY)
      const cx = Math.min(1, Math.max(0, d.cx + (p.x - d.start.x) / entry.width))
      const cy = Math.min(1, Math.max(0, d.cy + (p.y - d.start.y) / entry.height))
      setWm({ pos: 'custom', cx, cy })
    } else if (d.mode === 'rect') {
      setRect({ a: d.start, b: toImage(e.clientX, e.clientY) })
    } else if (d.mode === 'split' && entry) {
      const x = (e.clientX - r.left - pan.x) / (entry.width * zoom)
      setSplit(Math.min(100, Math.max(0, x * 100)))
    }
  }

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current
    drag.current = null
    setPanning(false)
    setCropDrag(false)
    setCornerDrag(-1)
    if (d?.mode === 'stroke') {
      const r1 = (n: number) => Math.round(n * 10) / 10
      addRefineOp({ kind: 'stroke', keep: d.keep, size: r1(d.size), pts: d.pts.map(r1) })
      return
    }
    // A click without dragging places a refine point: left keeps, right removes.
    if (d?.mode === 'pan' && !d.moved && refining && !spaceDown && !showCompare && entry && (d.button === 0 || d.button === 2)) {
      const p = toImage(e.clientX, e.clientY)
      if (p.x >= 0 && p.y >= 0 && p.x < entry.width && p.y < entry.height) {
        addRefineOp({ x: Math.round(p.x), y: Math.round(p.y), keep: d.button === 0 })
      }
    }
    if (d?.mode === 'rect' && rect && entry) {
      const x = Math.max(0, Math.min(rect.a.x, rect.b.x))
      const y = Math.max(0, Math.min(rect.a.y, rect.b.y))
      const x2 = Math.min(entry.width, Math.max(rect.a.x, rect.b.x))
      const y2 = Math.min(entry.height, Math.max(rect.a.y, rect.b.y))
      if (x2 - x > 2 && y2 - y > 2) {
        const ctx = canvasRef.current!.getContext('2d')!
        ctx.fillStyle = MASK_COLOR
        ctx.fillRect(x, y, x2 - x, y2 - y)
        useStore.setState({ maskDirty: true })
      }
      setRect(null)
    }
  }

  let cursorStyle = 'default'
  if (panning) cursorStyle = 'grabbing'
  else if (editing && !spaceDown) cursorStyle = 'crosshair'
  else if (movingWm && !showCompare) cursorStyle = 'move'
  else if (refineBrush && !spaceDown && !showCompare) cursorStyle = 'none'
  else if (refining && !spaceDown && !showCompare) cursorStyle = 'crosshair'
  else if (spaceDown || (entry && (!masking || showCompare))) cursorStyle = 'grab'
  else if (masking && brushMode) cursorStyle = 'none'
  else if (masking) cursorStyle = 'crosshair'

  return (
    <div
      ref={wrapRef}
      className={'viewport bg-' + canvasBg}
      style={{ cursor: cursorStyle, backgroundPosition: `${Math.round(pan.x)}px ${Math.round(pan.y)}px` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => {
        setCursor(null)
        useStore.setState({ pointer: null })
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {entry && (
        <div className="stage" style={{ left: pan.x, top: pan.y, width: vw * zoom, height: vh * zoom }}>
          {!editing && (
            <>
              <i className="crop tl" />
              <i className="crop tr" />
              <i className="crop bl" />
              <i className="crop br" />
            </>
          )}
          <div className="checker" />
          {idPrep ? (
            <IdPhotoCanvas prep={idPrep} o={idOpts} />
          ) : editing && hasGeometry(ep) ? (
            <EditCanvas entry={entry} p={ep} filter={filterString(ep)} />
          ) : (
            shown && (
              <img
                key={shown.id}
                src={shown.url}
                // Drawn once decoded, so a frame never waits for a big picture to decode.
                decoding="async"
                className={'shot' + (zoom > 2 ? ' pixelated' : '')}
                style={editing ? { filter: filterString(ep) } : undefined}
                draggable={false}
                alt=""
              />
            )
          )}
          {editing && (
            <>
              <svg className="svg-defs" width="0" height="0" aria-hidden>
                <filter id={WARMTH_FILTER_ID} colorInterpolationFilters="sRGB">
                  <feColorMatrix type="matrix" values={warmthMatrix(ep.warmth)} />
                </filter>
              </svg>
              {ep.crop && (
                <svg className="crop-dim" viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="none" aria-hidden>
                  <path fillRule="evenodd" d={`M0 0H${vw}V${vh}H0Z M${crop.x} ${crop.y}h${crop.w}v${crop.h}h${-crop.w}Z`} />
                </svg>
              )}
              <div
                className={'crop-box' + (cropDrag ? ' active' : '') + (ep.crop ? ' set' : '')}
                style={{ left: crop.x * zoom, top: crop.y * zoom, width: crop.w * zoom, height: crop.h * zoom }}
              >
                <i className="third v1" />
                <i className="third v2" />
                <i className="third h1" />
                <i className="third h2" />
                {HANDLES.map((h) => (
                  <span key={h} className={'crop-h ' + h} data-crop={h} />
                ))}
                {cropDrag && ep.crop && (
                  <span className="crop-size num">
                    {Math.round(crop.w)} × {Math.round(crop.h)}
                  </span>
                )}
              </div>
            </>
          )}
          {scan && !showCompare && (
            <>
              <svg className="scan-dim" viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="none" aria-hidden>
                <path
                  fillRule="evenodd"
                  d={`M0 0H${vw}V${vh}H0Z M${scan.quad.slice(0, 2).join(' ')}L${scan.quad.slice(2, 4).join(' ')}L${scan.quad.slice(4, 6).join(' ')}L${scan.quad.slice(6, 8).join(' ')}Z`}
                />
                <polygon className="scan-edge" points={scan.quad.join(' ')} vectorEffect="non-scaling-stroke" />
              </svg>
              {[0, 1, 2, 3].map((i) => (
                <span
                  key={i}
                  className={'scan-corner' + (cornerDrag === i ? ' active' : '')}
                  data-corner={i}
                  style={{ left: scan.quad[i * 2] * zoom, top: scan.quad[i * 2 + 1] * zoom }}
                  title="拖动对准纸张的角"
                />
              ))}
            </>
          )}
          {showCompare && (
            <>
              <img
                src={original.url}
                decoding="async"
                className={'compare-img' + (zoom > 2 ? ' pixelated' : '')}
                style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
                draggable={false}
                alt=""
              />
              <div className="split" style={{ left: `${split}%` }}>
                <div className="split-knob" data-handle="1">
                  <svg data-handle="1" width="16" height="16" viewBox="0 0 16 16">
                    <path data-handle="1" d="M6 4 2 8l4 4M10 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  </svg>
                </div>
              </div>
              <div className="compare-tag left">原图</div>
              <div className="compare-tag right">{entry.label}</div>
            </>
          )}
          {addingWm && !showCompare && <WatermarkCanvas entry={entry} o={wm} width={vw * zoom} height={vh * zoom} />}
          <canvas ref={canvasRef} className="mask" style={{ display: (masking || refineBrush) && !showCompare ? 'block' : 'none' }} />
          {!showCompare &&
            texts.map((b, i) => (
              <button
                key={i}
                className={'text-box' + (b.on ? ' on' : '')}
                title={b.on ? '会被去除，点击改为保留' : '会被保留，点击改为去除'}
                style={{ left: b.x * zoom, top: b.y * zoom, width: b.w * zoom, height: b.h * zoom }}
                onPointerDown={(ev) => {
                  if (ev.button !== 0 || spaceDown) return
                  ev.stopPropagation()
                  toggleText(i)
                }}
              />
            ))}
          {!showCompare &&
            points.map((p, i) => (
              <div key={i} className={'refine-pt ' + (p.keep ? 'keep' : 'drop')} style={{ left: p.x * zoom, top: p.y * zoom }}>
                <svg width="10" height="10" viewBox="0 0 10 10">
                  <path d={p.keep ? 'M5 1v8M1 5h8' : 'M1 5h8'} stroke="currentColor" strokeWidth="2" />
                </svg>
              </div>
            ))}
          {rect && (
            <div
              className="rect-preview"
              style={{
                left: Math.min(rect.a.x, rect.b.x) * zoom,
                top: Math.min(rect.a.y, rect.b.y) * zoom,
                width: Math.abs(rect.b.x - rect.a.x) * zoom,
                height: Math.abs(rect.b.y - rect.a.y) * zoom
              }}
            />
          )}
        </div>
      )}
      {showBrush && cursor && !spaceDown && !panning && !showCompare && (
        <div className="brush-cursor" style={{ left: cursor.x - brush / 2, top: cursor.y - brush / 2, width: brush, height: brush }} />
      )}
    </div>
  )
}
