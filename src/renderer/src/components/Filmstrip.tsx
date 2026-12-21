import { Cpu, Zap } from 'lucide-react'
import { jumpTo, useStore, viewH, viewW } from '../store'

function Readout() {
  const info = useStore((s) => s.info)
  const e = useStore((s) => s.history[s.index])
  const p = useStore((s) => s.pointer)
  const w = useStore(viewW)
  const h = useStore(viewH)
  const inside = p && e && p.x >= 0 && p.y >= 0 && p.x < w && p.y < h
  return (
    <div className="readout">
      {e && (
        <div className="readout-row">
          <span className="readout-key">尺寸</span>
          <span className="num">
            {w} × {h}
          </span>
        </div>
      )}
      {e && (
        <div className="readout-row">
          <span className="readout-key">位置</span>
          <span className="num">{inside ? `${Math.floor(p.x)}, ${Math.floor(p.y)}` : '–'}</span>
        </div>
      )}
      {info && (
        <div className={'device ' + info.device} title="所有处理都在本机完成，图片不会上传">
          {info.device === 'gpu' ? <Zap size={12} /> : <Cpu size={12} />}
          {info.device === 'gpu' ? 'GPU 加速' : 'CPU 模式'}
        </div>
      )}
    </div>
  )
}

export function Filmstrip() {
  const history = useStore((s) => s.history)
  const index = useStore((s) => s.index)
  const busy = useStore((s) => s.busy)
  return (
    <footer className="filmstrip">
      <div className="film-track">
        {history.length === 0 && <div className="film-empty">处理步骤会按顺序排在这里，点任意一步可以回到那个状态。</div>}
        {history.map((h, i) => (
          <button
            key={h.id}
            className={'film-item' + (i === index ? ' on' : '') + (i > index ? ' future' : '')}
            onClick={() => !busy && jumpTo(i)}
            title={i > index ? '已撤销的步骤，点击恢复' : h.label}
          >
            <div className="film-thumb">
              {h.thumb && <img src={h.thumb} alt="" draggable={false} />}
            </div>
            <div className="film-text">
              <span className="film-num num">{i + 1}</span>
              <span className="film-label">{h.label}</span>
            </div>
          </button>
        ))}
      </div>
      <Readout />
    </footer>
  )
}
