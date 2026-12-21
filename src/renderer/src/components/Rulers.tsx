import { useEffect, useRef, useState } from 'react'
import { useStore, viewH, viewW } from '../store'

const NICE = [1, 2, 5]

// Smallest "nice" step (1, 2, 5 × 10ⁿ image px) whose ticks land at least `min` screen px apart.
function pickStep(zoom: number, min: number): number {
  for (let p = 1; p < 1e6; p *= 10) for (const n of NICE) if (n * p * zoom >= min) return n * p
  return 1e6
}

const C = {
  bg: '#1e1e20',
  band: '#262628',
  tick: '#48484c',
  tickIn: '#7c7c82',
  text: '#8e8e93',
  pointer: '#ffd60a'
}

export function Ruler({ axis }: { axis: 'x' | 'y' }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const zoom = useStore((s) => s.zoom)
  const pan = useStore((s) => s.pan)
  const pointer = useStore((s) => s.pointer)
  const entry = useStore((s) => s.history[s.index])
  const vw = useStore(viewW)
  const vh = useStore(viewH)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [fontsReady, setFontsReady] = useState(false)

  useEffect(() => {
    document.fonts.ready.then(() => setFontsReady(true))
    const el = ref.current!
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const cv = ref.current
    if (!cv || !size.w || !size.h) return
    const dpr = window.devicePixelRatio || 1
    cv.width = Math.round(size.w * dpr)
    cv.height = Math.round(size.h * dpr)
    const ctx = cv.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = C.bg
    ctx.fillRect(0, 0, size.w, size.h)
    if (!entry) return

    const horiz = axis === 'x'
    const len = horiz ? size.w : size.h
    const thick = horiz ? size.h : size.w
    const offset = horiz ? pan.x : pan.y
    const extent = horiz ? vw : vh
    const toScreen = (v: number) => offset + v * zoom

    // Lighter band where the image sits.
    ctx.fillStyle = C.band
    const a = Math.max(0, toScreen(0))
    const b = Math.min(len, toScreen(extent))
    if (b > a) horiz ? ctx.fillRect(a, 0, b - a, thick) : ctx.fillRect(0, a, thick, b - a)

    const step = pickStep(zoom, 70)
    const minor = step % 5 === 0 ? step / 5 : step / 2
    const from = Math.floor(-offset / zoom / minor) * minor
    const to = (len - offset) / zoom

    ctx.font = '500 10px "Barlow Semi Condensed", "Barlow", sans-serif'
    ctx.textBaseline = 'top'
    ctx.lineWidth = 1
    for (let v = from; v <= to; v += minor) {
      const s = Math.round(toScreen(v)) + 0.5
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6
      const inside = v >= 0 && v <= extent
      ctx.strokeStyle = inside ? C.tickIn : C.tick
      const h = major ? thick * 0.55 : thick * 0.22
      ctx.beginPath()
      if (horiz) {
        ctx.moveTo(s, thick)
        ctx.lineTo(s, thick - h)
      } else {
        ctx.moveTo(thick, s)
        ctx.lineTo(thick - h, s)
      }
      ctx.stroke()
      if (major && minor >= 1) {
        ctx.fillStyle = inside ? C.text : C.tick
        const label = String(Math.round(v))
        if (horiz) ctx.fillText(label, s + 3, 3)
        else {
          ctx.save()
          ctx.translate(3, s - 3)
          ctx.rotate(-Math.PI / 2)
          ctx.fillText(label, 0, 0)
          ctx.restore()
        }
      }
    }

    // Edge that touches the canvas.
    ctx.strokeStyle = '#0c0c0d'
    ctx.beginPath()
    if (horiz) {
      ctx.moveTo(0, thick - 0.5)
      ctx.lineTo(len, thick - 0.5)
    } else {
      ctx.moveTo(thick - 0.5, 0)
      ctx.lineTo(thick - 0.5, len)
    }
    ctx.stroke()

    if (pointer) {
      const s = Math.round(toScreen(horiz ? pointer.x : pointer.y)) + 0.5
      ctx.strokeStyle = C.pointer
      ctx.beginPath()
      if (horiz) {
        ctx.moveTo(s, 0)
        ctx.lineTo(s, thick)
      } else {
        ctx.moveTo(0, s)
        ctx.lineTo(thick, s)
      }
      ctx.stroke()
    }
  }, [axis, zoom, pan, pointer, entry, vw, vh, size, fontsReady])

  return <canvas ref={ref} className={'ruler ruler-' + axis} />
}

export function RulerCorner() {
  return <div className="ruler-corner" />
}
