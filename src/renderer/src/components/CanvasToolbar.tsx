import { Columns2, Minus, Plus, Redo2, Scan, Undo2 } from 'lucide-react'
import { redo, undo, useStore, type CanvasBg } from '../store'
import { keys } from '../platform'

const BGS: { id: CanvasBg; label: string }[] = [
  { id: 'dark', label: '深灰' },
  { id: 'grey', label: '中灰' },
  { id: 'white', label: '白色' },
  { id: 'black', label: '黑色' }
]

const requestZoom = (v: number) => useStore.setState({ zoomRequest: { value: v, token: Math.random() } })

export function CanvasToolbar() {
  const zoom = useStore((s) => s.zoom)
  const compare = useStore((s) => s.compare)
  const canCompare = useStore((s) => s.index > 0)
  const bg = useStore((s) => s.canvasBg)
  const index = useStore((s) => s.index)
  const total = useStore((s) => s.history.length)
  const busy = useStore((s) => !!s.busy)
  return (
    <div className="canvas-toolbar" onPointerDown={(e) => e.stopPropagation()}>
      <button className="tb-btn" onClick={undo} disabled={index <= 0 || busy} title={`撤销 (${keys('Ctrl+Z')})`}>
        <Undo2 size={15} />
      </button>
      <button className="tb-btn" onClick={redo} disabled={index >= total - 1 || busy} title={`重做 (${keys('Ctrl+Shift+Z')})`}>
        <Redo2 size={15} />
      </button>
      <span className="tb-sep" />
      <button className="tb-btn" onClick={() => requestZoom(zoom / 1.25)} title="缩小">
        <Minus size={15} />
      </button>
      <button className="tb-zoom num" onClick={() => requestZoom(1)} title={`实际像素 (${keys('Ctrl+1')})`}>
        {Math.round(zoom * 100)}%
      </button>
      <button className="tb-btn" onClick={() => requestZoom(zoom * 1.25)} title="放大">
        <Plus size={15} />
      </button>
      <button className="tb-btn" onClick={() => useStore.setState({ fitToken: useStore.getState().fitToken + 1 })} title={`适应窗口 (${keys('Ctrl+0')})`}>
        <Scan size={15} />
      </button>
      <span className="tb-sep" />
      <button
        className={'tb-btn wide' + (compare ? ' on' : '')}
        disabled={!canCompare}
        onClick={() => useStore.setState({ compare: !compare })}
        title="与原图左右对比 (C)"
      >
        <Columns2 size={15} />
        <span className="tb-label">对比</span>
      </button>
      <span className="tb-sep tb-bgs-sep" />
      <div className="tb-bgs">
        {BGS.map((b) => (
          <button
            key={b.id}
            className={'tb-bg bg-' + b.id + (bg === b.id ? ' on' : '')}
            title={'画布背景：' + b.label}
            onClick={() => useStore.setState({ canvasBg: b.id })}
          />
        ))}
      </div>
    </div>
  )
}
