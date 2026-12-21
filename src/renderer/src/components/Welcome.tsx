import { useEffect } from 'react'
import { X } from 'lucide-react'
import { forgetRecent, openFromDialog, openFromPath, useStore } from '../store'
import { TOOLS } from '../tools'
import { isMac } from '../platform'

function RecentRow() {
  const recent = useStore((s) => s.recent)
  if (recent.length === 0) return null
  return (
    <section className="recent">
      <h3>最近打开</h3>
      <div className="recent-row">
        {recent.map((r) => (
          <div key={r.path} className="recent-item">
            <button className="recent-open" onClick={() => openFromPath(r.path)} title={r.path}>
              <div className="recent-thumb">{r.thumb && <img src={r.thumb} alt="" draggable={false} />}</div>
              <span className="recent-name">{r.name}</span>
              <span className="recent-size num">
                {r.width} × {r.height}
              </span>
            </button>
            <button className="recent-x" onClick={() => forgetRecent(r.path)} title="从列表中移除">
              <X size={12} />
            </button>
          </div>
        ))}
      </div>
    </section>
  )
}

const close = () => useStore.setState({ welcome: false })

export function Welcome() {
  const busy = useStore((s) => s.busy)
  // While a picture is loading, step aside so the progress shows.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  if (busy) return null
  return (
    <div
      className="welcome"
      role="dialog"
      aria-modal="true"
      aria-label="欢迎使用图刀"
      onPointerDown={(e) => {
        // A click on the dimmed backdrop closes the card.
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="welcome-inner">
        <div className="sheet">
          <button className="sheet-x" onClick={close} title="关闭（Esc）" aria-label="关闭">
            <X size={16} />
          </button>
          <h1 className="slogan">拿起“图刀”，立地成图</h1>
          <p className="lede">拖一张图进来就能开始。编辑、扫描、抠图、证件照、水印、马赛克、AI 消除、老照片修复、高清和体积，全部在这台电脑上完成，图片不会上传。</p>
          <div className="welcome-cta">
            <button className="btn blade lg" onClick={openFromDialog}>
              选择图片
            </button>
            <span className="kbd-hint">
              <kbd>{isMac ? '⌘' : 'Ctrl'}</kbd>
              <kbd>O</kbd>
            </span>
            <span className="formats">PNG、JPG、WebP、BMP、TIFF、AVIF</span>
          </div>
          <ul className="welcome-tools">
            {TOOLS.map((t) => {
              const Icon = t.icon
              return (
                <li key={t.id}>
                  <div className="wt-head">
                    <Icon size={16} />
                    <span>{t.label}</span>
                  </div>
                  <p>{t.desc}</p>
                </li>
              )
            })}
          </ul>
          <RecentRow />
        </div>
      </div>
    </div>
  )
}
