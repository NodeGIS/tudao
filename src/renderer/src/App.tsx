import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleAlert, Download, FolderOpen, Gauge, Info, X } from 'lucide-react'
import { applyEdit, cancelTask, detectScan, prepareIdPhoto, exportCurrent, openFromDialog, openFromPath, redo, setProgress, setStage, notify, closeDialog, undo, useStore } from './store'
import { TOOLS } from './tools'
import { keys } from './platform'
import { Viewport } from './components/Viewport'
import { Inspector } from './components/Inspector'
import { Ruler, RulerCorner } from './components/Rulers'
import { CanvasToolbar } from './components/CanvasToolbar'
import { Filmstrip } from './components/Filmstrip'
import { Welcome } from './components/Welcome'

function Logo() {
  // 图刀: a cleaver chopping into a picture. Same drawing as the app icon (scripts/make-icon.mjs).
  return (
    <svg className="logo" width="24" height="24" viewBox="0 0 24 24" aria-hidden>
      <rect x="2.6" y="8.6" width="12.4" height="12.4" rx="1.7" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <path d="M4.9 18.9 8.3 15 10.6 17.3 12 15.9 13.6 18.9Z" fill="currentColor" fillOpacity="0.8" />
      <g transform="translate(6.6 9.6) rotate(-33)" stroke="var(--chrome)" strokeWidth="0.9" strokeLinejoin="round" paintOrder="stroke">
        <path d="M0 0H10.4V5.5Q5.2 7.1 0.2 6.6Z" fill="#f2c230" />
        <rect x="10.4" y="0.5" width="5.8" height="2.9" rx="1.3" fill="#c9c7c0" />
        <circle cx="8.6" cy="1.7" r="0.75" fill="var(--chrome)" stroke="none" />
      </g>
    </svg>
  )
}

// Tool tabs get all the room between the logo and the buttons; when the labels don't fit,
// only the icons are shown (a hidden copy with labels is measured to decide).
function ToolTabs() {
  const tool = useStore((s) => s.tool)
  const boxRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)
  useLayoutEffect(() => {
    const box = boxRef.current!
    const check = () => setCompact(measureRef.current!.scrollWidth > box.clientWidth)
    const ro = new ResizeObserver(check)
    ro.observe(box)
    document.fonts.ready.then(check)
    return () => ro.disconnect()
  }, [])
  const tabs = (labels: boolean) =>
    TOOLS.map((t) => {
      const Icon = t.icon
      return (
        <button
          key={t.id}
          className={'tool-tab' + (tool === t.id ? ' on' : '')}
          onClick={() => useStore.setState({ tool: t.id })}
          title={t.desc}
          tabIndex={labels ? undefined : -1}
        >
          <Icon size={16} strokeWidth={1.8} />
          {labels && <span>{t.label}</span>}
        </button>
      )
    })
  return (
    <div className="tool-tabs-box" ref={boxRef}>
      <nav className={'tool-tabs' + (compact ? ' compact' : '')}>{tabs(!compact)}</nav>
      <div className="tool-tabs measure" ref={measureRef} aria-hidden>
        {tabs(true)}
      </div>
    </div>
  )
}

function TitleBar() {
  const has = useStore((s) => s.index >= 0)
  const busy = useStore((s) => s.busy)
  return (
    <header className="titlebar">
      <div className="tb-left">
        <Logo />
        <span className="brand-name">图刀</span>
        <button className="btn open-btn sm" onClick={openFromDialog} disabled={!!busy} title={`打开图片 (${keys('Ctrl+O')})`}>
          <FolderOpen size={15} /> 打开
        </button>
      </div>

      <ToolTabs />

      <div className="tb-right">
        <LiteBadge />
        <button className="icon-btn" onClick={showAbout} title="关于图刀" aria-label="关于图刀">
          <Info size={16} />
        </button>
        <button className="btn blade sm" onClick={exportCurrent} disabled={!has || !!busy} title={`导出 (${keys('Ctrl+S')})`}>
          <Download size={15} /> 导出
        </button>
      </div>
    </header>
  )
}

const PROJECT_URL = 'https://github.com/NodeGIS/tudao'

function showAbout(): void {
  const version = useStore.getState().info?.version
  notify('info', 'AI 图片工具：抠图、修图、证件照、老照片修复等，全部在本机完成。', {
    title: '关于图刀' + (version ? ` ${version}` : ''),
    list: ['项目主页：github.com/NodeGIS/tudao', '许可证：MIT-FC 1.0'],
    actions: [
      { label: '复制项目地址', run: () => navigator.clipboard.writeText(PROJECT_URL).then(() => notify('info', '项目地址已复制')) },
      { label: '好', primary: true }
    ]
  })
}

// What this computer can't do at full speed, in one sentence.
function liteText(): string | null {
  const info = useStore.getState().info
  if (!info) return null
  const parts: string[] = []
  if (info.hw.tier !== 'ok') parts.push(...info.hw.reasons)
  if (info.device === 'cpu') parts.push('没有可用的显卡加速')
  if (!parts.length) return null
  const mp = Math.round(info.hw.limits.maxPixels / 1e4)
  return `这台电脑${parts.join('，')}。已切换到省资源模式：AI 处理会慢一些${info.hw.tier !== 'ok' ? `，超过 ${mp} 万像素的图片打开时会自动缩小` : ''}。`
}

function LiteBadge() {
  const on = useStore((s) => !!s.info && (s.info.hw.tier !== 'ok' || s.info.device === 'cpu'))
  if (!on) return null
  return (
    <button className="lite-badge" onClick={() => notify('warn', liteText() ?? '', { title: '省资源模式' })} title="这台电脑配置偏低，点开看看">
      <Gauge size={14} /> 省资源模式
    </button>
  )
}

const fmtSecs = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} 秒` : `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`)

function BusyOverlay() {
  const busy = useStore((s) => s.busy)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!busy) return
    const t = setInterval(() => tick((n) => n + 1), 100)
    return () => clearInterval(t)
  }, [busy])
  if (!busy) return null
  const secs = (Date.now() - busy.start) / 1000
  if (busy.quiet && secs < 0.6) return null
  return (
    <div className="busy">
      <div className="busy-card">
        <div className="busy-top">
          <span className="busy-label">{busy.label}</span>
          <span className="busy-time num">{secs.toFixed(1)} 秒</span>
        </div>
        <div className={'bar' + (busy.progress == null ? ' indeterminate' : '')}>
          <div style={{ width: busy.progress == null ? undefined : `${busy.progress}%` }} />
        </div>
        <div className="busy-foot">
          <div className="busy-hint">{busyHint(busy.stage, busy.progress, secs)}</div>
          {busy.cancelable && secs > 1 && (
            <button className="btn ghost xs" onClick={cancelTask}>
              取消
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function busyHint(stage: string | undefined, progress: number | null, secs: number): string {
  const parts: string[] = []
  if (stage) parts.push(stage)
  if (progress != null) {
    parts.push(`已完成 ${progress.toFixed(0)}%`)
    // Estimate only once there is enough to go on.
    if (progress >= 5 && progress < 100 && secs > 2) parts.push(`约还需 ${fmtSecs((secs * (100 - progress)) / progress)}`)
  }
  if (!parts.length) parts.push(secs > 3 ? '第一次使用要先加载模型，之后会快很多' : '正在处理，请稍候')
  else if (progress == null && secs > 45) parts.push('这台电脑上会比较久，请耐心等待')
  return parts.join(' · ')
}

// Popups for 提示 (info) and 警告 (warn), one at a time. Enter picks the main button, Esc closes.
function DialogHost() {
  const d = useStore((s) => s.dialogs[0])
  useEffect(() => {
    if (!d) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeDialog(d.id)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [d])
  if (!d) return null
  const Icon = d.kind === 'info' ? Info : CircleAlert
  return (
    <div className="dialog-scrim" key={d.id}>
      <div className={'dialog ' + d.kind} role="alertdialog" aria-modal aria-labelledby={`dlg-${d.id}`}>
        <div className="dialog-icon">
          <Icon size={22} strokeWidth={2} />
        </div>
        <div className="dialog-body">
          <h2 id={`dlg-${d.id}`}>{d.title}</h2>
          <p>{d.text}</p>
          {d.list && (
            <ul>
              {d.list.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          )}
        </div>
        <div className="dialog-actions">
          {d.actions.map((a) => (
            <button key={a.label} className={'btn sm' + (a.primary ? ' blade' : ' ghost')} autoFocus={a.primary} onClick={() => closeDialog(d.id, a)}>
              {a.label}
            </button>
          ))}
        </div>
        <button className="dialog-x" aria-label="关闭" onClick={() => closeDialog(d.id)}>
          <X size={14} />
        </button>
      </div>
    </div>
  )
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return
      const s = useStore.getState()
      if (s.dialogs.length) return
      const ctrl = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      if (ctrl && k === 'o') {
        e.preventDefault()
        if (!s.busy) openFromDialog()
      } else if (ctrl && k === 's') {
        e.preventDefault()
        if (!s.busy) exportCurrent()
      } else if (ctrl && ((k === 'z' && e.shiftKey) || k === 'y')) {
        e.preventDefault()
        if (!s.busy) redo()
      } else if (ctrl && k === 'z') {
        e.preventDefault()
        if (!s.busy) undo()
      } else if (ctrl && k === '0') {
        useStore.setState({ fitToken: s.fitToken + 1 })
      } else if (ctrl && k === '1') {
        useStore.setState({ zoomRequest: { value: 1, token: Math.random() } })
      } else if (k === 'enter' && s.tool === 'edit' && !s.busy && (e.target as HTMLElement)?.tagName !== 'BUTTON') {
        applyEdit()
      } else if (!ctrl && k === 'c' && s.index > 0) {
        useStore.setState({ compare: !s.compare })
      } else if (k === '[') {
        useStore.setState({ brush: Math.max(4, Math.round(s.brush / 1.2)) })
      } else if (k === ']') {
        useStore.setState({ brush: Math.min(240, Math.round(s.brush * 1.2)) })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

export default function App() {
  const welcome = useStore((s) => s.welcome)
  const has = useStore((s) => s.index >= 0)
  const tool = useStore((s) => s.tool)
  const mattingModel = useStore((s) => s.matting.model)
  const entryId = useStore((s) => s.history[s.index]?.id)
  const idle = useStore((s) => !s.busy)
  const scanTab = useStore((s) => s.scanTab)
  const [dragOver, setDragOver] = useState(false)
  useShortcuts()

  // Load the model for the current tool in the background, so the first click is fast.
  useEffect(() => {
    // The edit tool is the first step; most people cut out next, so get that model ready too.
    if (tool === 'cutout' || tool === 'edit') window.api.warmup(mattingModel)
    else if (tool === 'idphoto') window.api.warmup('birefnet')
    else if (tool === 'erase' || tool === 'watermark' || tool === 'restore') window.api.warmup('lama')
    if (tool === 'watermark' || tool === 'mosaic') window.api.warmup('ocr')
  }, [tool, mattingModel])

  // Scan tool: find the page edges as soon as an image is shown.
  useEffect(() => {
    if (tool === 'scan' && scanTab === 'doc' && entryId && idle) detectScan()
  }, [tool, scanTab, entryId, idle])

  // ID photo tool: find the face and cut the person out as soon as an image is shown.
  useEffect(() => {
    if (tool === 'idphoto' && entryId && idle) prepareIdPhoto()
  }, [tool, entryId, idle])

  useEffect(() => {
    window.api.info().then((info) => {
      useStore.setState({ info })
      // Weaker computers start on the lighter settings; people can still switch back.
      if (info.hw.tier !== 'ok') {
        const s = useStore.getState()
        useStore.setState({ matting: { ...s.matting, model: 'isnet' }, upscale: { ...s.upscale, scale: 2 } })
        if (info.hw.tier === 'low') notify('warn', liteText()!, { title: '这台电脑配置偏低' })
        else
          notify('warn', 'AI 功能需要较多内存，在这台电脑上很可能非常慢，甚至处理不完。建议换一台内存 8 GB 以上的电脑使用。', {
            title: '这台电脑配置太低，图刀无法正常运行',
            list: info.hw.reasons,
            actions: [
              { label: '退出', run: () => window.close() },
              { label: '仍然试用', primary: true }
            ]
          })
      } else if (info.memory) notify('warn', info.memory, { title: '内存不足' })
    })
    window.api.initialFile().then((p) => {
      if (p) openFromPath(p)
    })
    const off = [
      window.api.onProgress(setProgress),
      window.api.onStage(setStage),
      window.api.onOpenRequest((p) => {
        if (!useStore.getState().busy) openFromPath(p)
      })
    ]
    return () => off.forEach((f) => f())
  }, [])

  // The GPU is only known to work after the first model loads. If it fell back to the processor, say so once.
  useEffect(() => {
    if (!idle) return
    const before = useStore.getState().info
    if (!before || before.device === 'cpu') return
    window.api.info().then((info) => {
      if (info.device === 'cpu' && useStore.getState().info?.device !== 'cpu') {
        useStore.setState({ info })
        notify('warn', '没有找到可用的显卡，AI 功能改由处理器运行，会慢一些。', { title: '没有显卡加速' })
      }
    })
  }, [idle])

  return (
    <div
      className="app"
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !e.relatedTarget) setDragOver(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        const f = e.dataTransfer.files[0]
        if (f) openFromPath(window.api.pathForFile(f))
      }}
    >
      <TitleBar />
      <div className="main">
        <section className={'canvas-area' + (has ? ' has-image' : '')}>
          {has ? (
            <>
              <RulerCorner />
              <Ruler axis="x" />
              <Ruler axis="y" />
              <div className="viewport-wrap">
                <Viewport />
                <CanvasToolbar />
              </div>
            </>
          ) : (
            <div className="empty-canvas">
              <button className="btn blade" onClick={openFromDialog}>
                <FolderOpen size={16} />
                打开图片
              </button>
              <p>或者把图片拖到这里</p>
              <button className="link" onClick={() => useStore.setState({ welcome: true })}>
                显示欢迎页
              </button>
            </div>
          )}
          <BusyOverlay />
          {dragOver && (
            <div className="drop-overlay">
              <div className="drop-frame">松开鼠标，打开这张图片</div>
            </div>
          )}
        </section>
        <Inspector />
      </div>
      <Filmstrip />
      {!has && welcome && <Welcome />}
      <DialogHost />
    </div>
  )
}
