import { useEffect, useRef, type ReactNode } from 'react'
import type { ScanMode } from '../../../preload'
import { X, ScanSearch, ScanFace, IdCard, SlidersHorizontal, Bold, ImagePlus, Stamp, Brush, Check, Download, FlipHorizontal2, FlipVertical2, MousePointerClick, RotateCcw, RotateCw, ScanText, Square, Undo2, Maximize, Crosshair } from 'lucide-react'
import { hasChanges, oriented, roundRect, type Aspect } from '../edit'
import { wmReady, type WmPos } from '../watermark'
import { ID_BGS, ID_PRESETS, idPreset, sheetLayout } from '../idphoto'
import {
  applyEdit,
  editParams,
  flipEdit,
  resetEdit,
  rotateEdit,
  setAspect,
  setEdit,
  clearRefine,
  current,
  currentScan,
  currentTexts,
  detectScan,
  fullScanQuad,
  runScan,
  detectText,
  exportCurrent,
  formatBytes,
  pushResult,
  refineActive,
  refineOps,
  runFitSize,
  runVectorize,
  setVector,
  VECTOR_DEFAULTS,
  runTask,
  setAllTexts,
  undoRefineStep,
  useStore,
  setWm,
  pickWmLogo,
  applyWatermark,
  applyIdPhoto,
  backToIdSource,
  currentIdPrep,
  prepareIdPhoto,
  setIdOpts,
  setMosaic,
  setRestore,
  applyLook,
  setIdCopySide,
  pickIdCopySide,
  runIdCopy,
  notify,
  ask,
  type MattingModel,
  type Tool
} from '../store'
import { clearMask, drawMaskPng, fillMaskRects, maskCanvas, maskPng } from '../mask'
import { mosaicBlock } from '../mosaic'
import { work } from '../work'
import { LOOKS } from '../looks'

const MATTING_OPTIONS: { id: MattingModel; name: string; speed: string; desc: string }[] = [
  { id: 'birefnet', name: '精细', speed: '约 10 秒', desc: '边缘最干净，发丝和毛绒细节最好' },
  { id: 'isnet', name: '快速', speed: '1 秒内', desc: '通用模型，显卡加速，适合商品图' },
  { id: 'human', name: '人像', speed: '1 秒内', desc: '专为人物训练，证件照效果稳定' }
]

const missing = () => notify('warn', '软件文件不完整，缺少这项功能需要的 AI 组件。请重新解压完整的软件包。', { title: '缺少组件' })

/** Checks the output size before a big job: too big is refused, merely big asks first. */
async function sizeOk(px: number, maxOut: number): Promise<boolean> {
  const wan = Math.round(px / 1e4)
  if (px > maxOut) {
    notify('warn', `放大后约 ${wan} 万像素，超出这台电脑能处理的大小。请选小一点的倍数，或先用「编辑」把图片裁小。`, { title: '图片太大' })
    return false
  }
  if (px > 64e6) return ask('warn', '结果会很大', `放大后约 ${wan} 万像素，处理会比较慢，也会占用较多内存。要继续吗？`, '继续')
  return true
}

const BG_OPTIONS: { value: string | null; label: string }[] = [
  { value: null, label: '透明' },
  { value: '#ffffff', label: '白色' },
  { value: '#000000', label: '黑色' },
  { value: '#438edb', label: '证件蓝' },
  { value: '#d9001b', label: '证件红' }
]

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        <h3>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  )
}

function Segmented<T extends string | number>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  // The selected look is one thumb that slides between options.
  const i = props.options.findIndex((o) => o.value === props.value)
  return (
    <div className="segmented">
      {i >= 0 && <span className="seg-thumb" aria-hidden style={{ ['--i' as string]: i, ['--n' as string]: props.options.length }} />}
      {props.options.map((o) => (
        <button key={String(o.value)} className={o.value === props.value ? 'on' : ''} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

function BrushSize() {
  const brush = useStore((s) => s.brush)
  return (
    <Section title="画笔大小" aside={<span className="num value">{brush} px</span>}>
      <input
        type="range"
        min={4}
        max={240}
        value={brush}
        onChange={(e) => useStore.setState({ brush: Number(e.target.value) })}
        style={{ ['--pct' as string]: `${((brush - 4) / 236) * 100}%` }}
      />
      <div className="hint">
        按 <kbd>[</kbd> <kbd>]</kbd> 快速调整
      </div>
    </Section>
  )
}

function LastRun({ tool }: { tool: string }) {
  const last = useStore((s) => s.lastRun)
  if (!last || last.label !== tool) return null
  return <div className="last-run">上次用时 <span className="num">{(last.ms / 1000).toFixed(1)}</span> 秒</div>
}

function Foot({ tool, children }: { tool: string; children: ReactNode }) {
  return (
    <div className="inspector-foot">
      {children}
      <LastRun tool={tool} />
    </div>
  )
}

async function applyInpaint(tool: 'watermark' | 'erase') {
  const e = current()
  if (!e) return
  const texts = tool === 'watermark' ? currentTexts(useStore.getState()).filter((b) => b.on) : []
  const mask = await maskPng(texts)
  if (!mask) return
  await runTask(
    tool === 'watermark' ? '正在去除水印' : '正在消除选中的物体',
    async () => {
      const r = await window.api.inpaint(e.data, mask)
      clearMask()
      pushResult(tool === 'watermark' ? '去水印' : 'AI 消除', r)
    },
    tool
  )
}

function MaskFoot({ tool, cta }: { tool: 'watermark' | 'erase'; cta: string }) {
  const painted = useStore((s) => s.maskDirty)
  const textOn = useStore((s) => tool === 'watermark' && currentTexts(s).some((b) => b.on))
  const dirty = painted || textOn
  const busy = useStore((s) => s.busy)
  const lamaOk = useStore((s) => s.info?.models.lama ?? true)
  return (
    <Foot tool={tool}>
      <div className="foot-row">
        <button
          className="btn ghost square"
          disabled={!painted}
          title="清除涂抹和框选"
          onClick={() => {
            clearMask()
            useStore.setState({ maskDirty: false })
          }}
        >
          <RotateCcw size={16} />
        </button>
        <button className="btn blade grow" disabled={!dirty || !!busy} onClick={() => (lamaOk ? applyInpaint(tool) : missing())}>
          {cta}
        </button>
      </div>
      {!dirty && <div className="foot-note">先在图片上{tool === 'watermark' ? '框出水印，或识别文字' : '涂抹要消除的地方'}</div>}
    </Foot>
  )
}

function CutoutPanel() {
  const m = useStore((s) => s.matting)
  const models = useStore((s) => s.info?.models)
  const slow = useStore((s) => !!s.info && (s.info.hw.tier !== 'ok' || s.info.device === 'cpu'))
  const busy = useStore((s) => s.busy)
  const custom = m.background && !BG_OPTIONS.some((o) => o.value === m.background)
  const bgLabel = BG_OPTIONS.find((o) => o.value === m.background)?.label ?? m.background?.toUpperCase()
  const run = () => {
    const e = current()
    if (!e) return
    const opt = MATTING_OPTIONS.find((o) => o.id === m.model)!
    runTask(
      `正在${opt.name}抠图`,
      async () => {
        const r = await window.api.removeBg(e.data, m)
        const out = pushResult(`${opt.name}抠图`, r)
        useStore.setState({ refine: { sourceId: e.id, cutoutId: out.id, resultId: null, opts: { ...m }, ops: [] } })
      },
      'cutout'
    )
  }
  return (
    <>
      <div className="inspector-body">
        <Section title="抠图模型">
          <div className="cards">
            {MATTING_OPTIONS.map((o) => (
              <button
                key={o.id}
                className={'card' + (m.model === o.id ? ' on' : '')}
                disabled={models ? !models[o.id] : false}
                onClick={() => useStore.setState({ matting: { ...m, model: o.id } })}
              >
                <span className="card-radio">{m.model === o.id && <Check size={11} strokeWidth={3} />}</span>
                <span className="card-main">
                  <span className="card-top">
                    <span className="card-name">{o.name}</span>
                    <span className="card-speed">{slow && o.id === 'birefnet' ? '这台电脑上较慢' : slow ? '几秒' : o.speed}</span>
                  </span>
                  <span className="card-desc">{o.desc}</span>
                </span>
              </button>
            ))}
          </div>
        </Section>
        <Section title="背景" aside={<span className="value">{bgLabel}</span>}>
          <div className="swatches">
            {BG_OPTIONS.map((o) => (
              <button
                key={o.label}
                title={o.label}
                className={'swatch' + (m.background === o.value ? ' on' : '') + (o.value ? '' : ' transparent')}
                style={o.value ? { background: o.value } : undefined}
                onClick={() => useStore.setState({ matting: { ...m, background: o.value } })}
              />
            ))}
            <label className={'swatch custom' + (custom ? ' on' : '')} title="自定义颜色" style={custom ? { background: m.background! } : undefined}>
              <input type="color" value={custom ? m.background! : '#f2c230'} onChange={(e) => useStore.setState({ matting: { ...m, background: e.target.value } })} />
            </label>
          </div>
          <div className="hint">{m.background ? '抠出主体后铺上这个底色。' : '保留透明背景，导出 PNG 即可直接使用。'}</div>
        </Section>
        <RefineSection />
        <LookSection />
      </div>
      <Foot tool="cutout">
        <button className="btn blade grow" disabled={!!busy} onClick={run}>
          开始抠图
        </button>
      </Foot>
    </>
  )
}

function LookSection() {
  const ready = useStore(refineActive)
  const busy = useStore((s) => s.busy)
  return (
    <Section title="一键成品">
      <div className="looks">
        {LOOKS.map((l) => (
          <button key={l.id} className="look" title={l.desc} disabled={!ready || !!busy} onClick={() => applyLook(l.id)}>
            <span className={'look-thumb ' + l.id} aria-hidden />
            <span className="look-name">{l.name}</span>
          </button>
        ))}
      </div>
      <div className="hint">{ready ? '每种都会生成新的一步，抠图结果还在下方历史里。' : '先抠图，再一键做成商品主图、虚化背景或贴纸。'}</div>
    </Section>
  )
}

function RefineSection() {
  const samOk = useStore((s) => s.info?.models.sam ?? true)
  const active = useStore(refineActive)
  const ops = useStore(refineOps)
  const mode = useStore((s) => (samOk ? s.refineMode : 'brush'))
  const busy = useStore((s) => s.busy)
  const keep = ops.filter((o) => o.keep).length
  const setMode = (m: 'click' | 'brush') => useStore.setState({ refineMode: m })
  return (
    <>
      <Section title="修正抠图" aside={active && ops.length > 0 ? <span className="value num">{ops.length} 步</span> : undefined}>
        {active ? (
          <>
            <div className="mode-row">
              <button
                className={'mode' + (mode === 'click' ? ' on' : '')}
                disabled={!samOk}
                title={samOk ? undefined : '缺少 SAM 模型文件'}
                onClick={() => setMode('click')}
              >
                <MousePointerClick size={18} strokeWidth={1.6} />
                <span>点选</span>
              </button>
              <button className={'mode' + (mode === 'brush' ? ' on' : '')} onClick={() => setMode('brush')}>
                <Brush size={18} strokeWidth={1.6} />
                <span>画笔</span>
              </button>
            </div>
            <div className="click-legend">
              <span>
                <i className="refine-dot keep" />
                {mode === 'click' ? '左键点：补回漏掉的部分' : '左键涂：补回漏掉的部分'}
              </span>
              <span>
                <i className="refine-dot drop" />
                {mode === 'click' ? '右键点：去掉多余的部分' : '右键涂：去掉多余的部分'}
              </span>
            </div>
            {ops.length > 0 && (
              <div className="refine-actions">
                <button className="btn ghost sm" disabled={!!busy} onClick={undoRefineStep}>
                  <Undo2 size={14} />
                  撤销上一步
                </button>
                <button className="btn ghost sm" disabled={!!busy} onClick={clearRefine}>
                  <RotateCcw size={14} />
                  全部清除
                </button>
              </div>
            )}
            <div className="hint">
              {ops.length > 0
                ? `已补回 ${keep} 处，去掉 ${ops.length - keep} 处。`
                : mode === 'click'
                  ? '自动识别出整块区域，适合补回或去掉一整个物体。拖动仍然是移动画面。'
                  : '涂到哪里改到哪里，适合细小的边角。按住空格或鼠标中键拖动画面。'}
            </div>
          </>
        ) : (
          <div className="hint">抠图完成后，可以点选或用画笔补回漏掉的部分、去掉多余的部分。</div>
        )}
      </Section>
      {active && mode === 'brush' && <BrushSize />}
    </>
  )
}

function TextDetectSection() {
  const ok = useStore((s) => s.info?.models.ocr ?? true)
  const texts = useStore(currentTexts)
  const busy = useStore((s) => s.busy)
  const ran = useStore((s) => !!s.texts && s.texts.entryId === s.history[s.index]?.id)
  if (!ok) return null
  const on = texts.filter((b) => b.on).length
  return (
    <Section title="自动识别" aside={ran && texts.length > 0 ? <span className="value num">{on} / {texts.length}</span> : undefined}>
      <button className="btn ghost wide" disabled={!!busy} onClick={detectText}>
        <ScanText size={15} />
        {ran ? '重新识别文字' : '识别图中的文字和水印'}
      </button>
      {ran && texts.length > 0 && (
        <>
          <div className="text-legend">
            <span>
              <i className="text-swatch on" />
              去除
            </span>
            <span>
              <i className="text-swatch" />
              保留
            </span>
            <span className="text-all">
              <button className="link" onClick={() => setAllTexts(true)}>
                全选
              </button>
              <button className="link" onClick={() => setAllTexts(false)}>
                全不选
              </button>
            </span>
          </div>
          <div className="hint">已自动选中靠近边角的小字。点图上的方框切换去除或保留。</div>
        </>
      )}
    </Section>
  )
}

function RemoveWatermark() {
  const mode = useStore((s) => s.watermarkMode)
  return (
    <>
      <Section title="选择方式">
        <div className="mode-row">
          <button className={'mode' + (mode === 'rect' ? ' on' : '')} onClick={() => useStore.setState({ watermarkMode: 'rect' })}>
            <Square size={18} strokeWidth={1.6} />
            <span>框选</span>
          </button>
          <button className={'mode' + (mode === 'brush' ? ' on' : '')} onClick={() => useStore.setState({ watermarkMode: 'brush' })}>
            <Brush size={18} strokeWidth={1.6} />
            <span>画笔</span>
          </button>
        </div>
        <div className="hint">{mode === 'rect' ? '在图上拖出方框盖住水印，可以连续框几处。' : '沿着水印涂抹，比水印稍大一圈效果更好。'}</div>
      </Section>
      <TextDetectSection />
      {mode === 'brush' && <BrushSize />}
    </>
  )
}

const WM_COLORS = ['#ffffff', '#000000', '#f2c230', '#e5484d', '#3b82f6']
const WM_POS: WmPos[] = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br']

function Slider(props: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void }) {
  const { label, value, min, max, step = 1, unit = '' } = props
  return (
    <div className="adjust">
      <div className="adjust-head">
        <span>{label}</span>
        <span className="num">
          {step < 1 ? value.toFixed(1) : value}
          {unit}
        </span>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => props.onChange(Number(e.target.value))}
        style={{ ['--pct' as string]: `${((value - min) / (max - min)) * 100}%` }}
      />
    </div>
  )
}

function AddWatermark() {
  const o = useStore((s) => s.wm)
  const custom = !WM_COLORS.includes(o.color.toLowerCase())
  return (
    <>
      <Section title="内容">
        <Segmented
          value={o.kind}
          options={[
            { value: 'text', label: '文字' },
            { value: 'image', label: '图片 / Logo' }
          ]}
          onChange={(kind) => setWm({ kind })}
        />
        {o.kind === 'text' ? (
          <>
            <input className="wm-text" value={o.text} placeholder="输入水印文字，例如 © 你的名字" maxLength={60} onChange={(e) => setWm({ text: e.target.value })} />
            <div className="wm-style">
              <div className="swatches">
                {WM_COLORS.map((c) => (
                  <button key={c} title={c} className={'swatch' + (o.color.toLowerCase() === c ? ' on' : '')} style={{ background: c }} onClick={() => setWm({ color: c })} />
                ))}
                <label className={'swatch custom' + (custom ? ' on' : '')} title="自定义颜色" style={custom ? { background: o.color } : undefined}>
                  <input type="color" value={o.color} onChange={(e) => setWm({ color: e.target.value })} />
                </label>
              </div>
              <div className="wm-toggles">
                <button className={'chip' + (o.bold ? ' on' : '')} onClick={() => setWm({ bold: !o.bold })} title="粗体">
                  <Bold size={13} />
                </button>
                <button className={'chip' + (o.shadow ? ' on' : '')} onClick={() => setWm({ shadow: !o.shadow })} title="加阴影，深浅背景上都看得清">
                  阴影
                </button>
              </div>
            </div>
          </>
        ) : (
          <label className="logo-pick">
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) pickWmLogo(f)
                e.target.value = ''
              }}
            />
            {o.logo ? (
              <>
                <span className="logo-thumb">
                  <img src={o.logo.url} alt="" />
                </span>
                <span className="logo-name">
                  <span>{o.logo.name}</span>
                  <em>点击更换</em>
                </span>
              </>
            ) : (
              <>
                <ImagePlus size={18} />
                <span>选择 Logo 图片（透明 PNG 最好）</span>
              </>
            )}
          </label>
        )}
      </Section>
      <Section title="排列">
        <Segmented
          value={o.layout}
          options={[
            { value: 'single', label: '单个' },
            { value: 'tile', label: '铺满' }
          ]}
          onChange={(layout) => setWm(layout === 'tile' && o.layout !== 'tile' && o.angle === 0 ? { layout, angle: 30 } : { layout })}
        />
        {o.layout === 'single' ? (
          <div className="pos-row">
            <div className="pos-grid">
              {WM_POS.map((p) => (
                <button key={p} className={o.pos === p ? 'on' : ''} onClick={() => setWm({ pos: p })} aria-label={'位置 ' + p}>
                  <i />
                </button>
              ))}
            </div>
            <div className="hint">选一个位置，或直接在图上拖动水印。</div>
          </div>
        ) : (
          <Slider label="间距" value={o.gap} min={0.5} max={6} step={0.1} onChange={(gap) => setWm({ gap })} />
        )}
      </Section>
      <Section title="外观">
        <Slider label="大小" value={o.size} min={1} max={25} step={0.5} unit="%" onChange={(size) => setWm({ size })} />
        <Slider label="不透明度" value={o.opacity} min={5} max={100} unit="%" onChange={(opacity) => setWm({ opacity })} />
        <Bipolar label="角度" value={o.angle} min={-90} max={90} unit="°" onChange={(angle) => setWm({ angle })} />
      </Section>
    </>
  )
}

function WatermarkPanel() {
  const tab = useStore((s) => s.wmTab)
  const ready = useStore((s) => wmReady(s.wm))
  const busy = useStore((s) => s.busy)
  const has = useStore((s) => s.index >= 0)
  const kind = useStore((s) => s.wm.kind)
  return (
    <>
      <div className="inspector-tabs">
        <Segmented
          value={tab}
          options={[
            { value: 'remove', label: '去水印' },
            { value: 'add', label: '加水印' }
          ]}
          onChange={(wmTab) => useStore.setState({ wmTab })}
        />
      </div>
      <div className="inspector-body">{tab === 'remove' ? <RemoveWatermark /> : <AddWatermark />}</div>
      {tab === 'remove' ? (
        <MaskFoot tool="watermark" cta="去除水印" />
      ) : (
        <Foot tool="addwm">
          <button className="btn blade grow" disabled={!ready || !!busy || !has} onClick={applyWatermark}>
            <Stamp size={16} />
            添加水印
          </button>
          {!ready && <div className="foot-note">{kind === 'text' ? '先输入水印文字' : '先选择一张 Logo 图片'}</div>}
        </Foot>
      )}
    </>
  )
}

function SelectMode({ hint }: { hint?: string }) {
  const mode = useStore((s) => s.watermarkMode)
  return (
    <Section title="选择区域">
      <div className="mode-row">
        <button className={'mode' + (mode === 'rect' ? ' on' : '')} onClick={() => useStore.setState({ watermarkMode: 'rect' })}>
          <Square size={18} strokeWidth={1.6} />
          <span>框选</span>
        </button>
        <button className={'mode' + (mode === 'brush' ? ' on' : '')} onClick={() => useStore.setState({ watermarkMode: 'brush' })}>
          <Brush size={18} strokeWidth={1.6} />
          <span>画笔</span>
        </button>
      </div>
      {hint && <div className="hint">{hint}</div>}
    </Section>
  )
}

async function selectFaces() {
  const e = current()
  if (!e) return
  await runTask(
    '正在找人脸',
    async () => {
      const faces = await window.api.faces(e.data)
      if (!faces.length) {
        notify('warn', '没有找到人脸，可以在图上手动框选。')
        return
      }
      // A little bigger than the detector's box, so hairline and chin are covered too.
      fillMaskRects(faces.map((f) => ({ x: f.x - f.w * 0.15, y: f.y - f.h * 0.2, w: f.w * 1.3, h: f.h * 1.35 })))
      useStore.setState({ maskDirty: true })
      notify('info', `选中了 ${faces.length} 张人脸。`)
    },
    undefined,
    true
  )
}

async function selectTextForMosaic() {
  const e = current()
  if (!e) return
  await runTask(
    '正在找文字',
    async () => {
      const boxes = await window.api.detectText(e.data)
      if (!boxes.length) {
        notify('warn', '没有找到文字，可以在图上手动框选。')
        return
      }
      // A little margin, so the edges of letters are covered too.
      fillMaskRects(boxes.map((b) => ({ x: b.x - b.h * 0.15, y: b.y - b.h * 0.15, w: b.w + b.h * 0.3, h: b.h * 1.3 })))
      useStore.setState({ maskDirty: true })
      notify('info', `选中了 ${boxes.length} 处文字，还可以再框选补充。`)
    },
    undefined,
    true
  )
}

async function addMosaic() {
  const e = current()
  const mask = maskCanvas()
  if (!e || !mask) return
  const o = useStore.getState().mosaic
  await runTask(
    '正在打码',
    async () => {
      const bmp = await createImageBitmap(mask)
      const r = await work('mosaic', [e.data, e.width, e.height, bmp, o], [bmp])
      clearMask()
      pushResult('加马赛克', r)
    },
    'mosaic',
    true
  )
}

async function removeMosaic() {
  const e = current()
  if (!e) return
  const s = useStore.getState()
  const restore = s.mosaicFix === 'restore'
  const mask = s.maskDirty ? await maskPng() : null
  if (!restore && !mask) return
  await runTask(
    restore ? '正在用 AI 还原马赛克' : '正在抹掉马赛克',
    async () => {
      const r = restore ? await window.api.demosaic(e.data, mask) : await window.api.inpaint(e.data, mask!)
      clearMask()
      pushResult(restore ? '还原马赛克' : '抹掉马赛克', r)
    },
    'unmosaic'
  )
}

const FIX_OPTIONS: { id: 'restore' | 'erase'; name: string; desc: string }[] = [
  { id: 'restore', name: 'AI 还原', desc: '去掉方块，人脸由修复模型重新画出。是 AI 推测的样子，不是原图' },
  { id: 'erase', name: '直接抹掉', desc: '当作杂物抹去，用周围画面补上，适合不需要还原的地方' }
]

function MosaicPanel() {
  const tab = useStore((s) => s.mosaicTab)
  const o = useStore((s) => s.mosaic)
  const fix = useStore((s) => s.mosaicFix)
  const mode = useStore((s) => s.watermarkMode)
  const painted = useStore((s) => s.maskDirty)
  const busy = useStore((s) => s.busy)
  const size = useStore((s) => s.history[s.index])
  const faceOk = useStore((s) => s.info?.models.face ?? true)
  const restoreOk = useStore((s) => s.info?.models.faceRestore ?? true)
  const textOk = useStore((s) => s.info?.models.ocr ?? true)
  const block = size ? mosaicBlock(o, size.width, size.height) : 0
  const canRun = tab === 'add' ? painted : fix === 'restore' || painted
  return (
    <>
      <div className="inspector-tabs">
        <Segmented
          value={tab}
          options={[
            { value: 'add', label: '加马赛克' },
            { value: 'remove', label: '去马赛克' }
          ]}
          onChange={(mosaicTab) => useStore.setState({ mosaicTab })}
        />
      </div>
      <div className="inspector-body">
        {tab === 'add' ? (
          <>
            <SelectMode hint={mode === 'rect' ? '在图上拖出方框，可以连续框几处。' : '涂满要打码的地方。'} />
            <div className="foot-row">
              <button className="btn ghost grow" disabled={!!busy || !faceOk || !size} onClick={selectFaces}>
                <ScanFace size={16} />
                框选人脸
              </button>
              <button className="btn ghost grow" disabled={!!busy || !textOk || !size} onClick={selectTextForMosaic} title="车牌、电话、地址、聊天记录里的名字等">
                <ScanText size={16} />
                框选文字
              </button>
            </div>
            <Section title="样式">
              <Segmented
                value={o.style}
                options={[
                  { value: 'pixel', label: '像素块' },
                  { value: 'blur', label: '模糊' }
                ]}
                onChange={(style) => setMosaic({ style })}
              />
            </Section>
            <Section title="强度" aside={<span className="value num">{o.style === 'pixel' ? `方块 ${block} px` : `半径 ${block} px`}</span>}>
              <input
                type="range"
                aria-label="强度"
                min={1}
                max={100}
                value={o.strength}
                onChange={(ev) => setMosaic({ strength: Number(ev.target.value) })}
                style={{ ['--pct' as string]: `${((o.strength - 1) / 99) * 100}%` }}
              />
              <div className="hint">方块太小，AI 有可能把内容还原出来。人脸、车牌建议用大一些的方块。</div>
            </Section>
          </>
        ) : (
          <>
            <Section title="去除方式">
              <div className="cards">
                {FIX_OPTIONS.map((f) => (
                  <button
                    key={f.id}
                    className={'card' + (fix === f.id ? ' on' : '')}
                    disabled={f.id === 'restore' && !restoreOk}
                    title={f.id === 'restore' && !restoreOk ? '缺少人脸修复模型文件' : undefined}
                    onClick={() => useStore.setState({ mosaicFix: f.id })}
                  >
                    <span className="card-radio">{fix === f.id && <Check size={11} strokeWidth={3} />}</span>
                    <span className="card-main">
                      <span className="card-top">
                        <span className="card-name">{f.name}</span>
                      </span>
                      <span className="card-desc">{f.desc}</span>
                    </span>
                  </button>
                ))}
              </div>
            </Section>
            <SelectMode hint={fix === 'restore' ? '不圈也可以，会自动找出马赛克；找得不准时再框出打码的地方。' : '框出或涂满要抹掉的马赛克。'} />
          </>
        )}
        {mode === 'brush' && <BrushSize />}
      </div>
      <Foot tool={tab === 'add' ? 'mosaic' : 'unmosaic'}>
        <div className="foot-row">
          <button
            className="btn ghost square"
            disabled={!painted}
            title="清除涂抹和框选"
            onClick={() => {
              clearMask()
              useStore.setState({ maskDirty: false })
            }}
          >
            <RotateCcw size={16} />
          </button>
          <button className="btn blade grow" disabled={!canRun || !!busy || !size} onClick={tab === 'add' ? addMosaic : removeMosaic}>
            {tab === 'add' ? '打上马赛克' : fix === 'restore' ? '还原马赛克' : '抹掉马赛克'}
          </button>
        </div>
        {!canRun && <div className="foot-note">{tab === 'add' ? '先框出要打码的地方，或自动框选人脸、文字' : '先框出要抹掉的马赛克'}</div>}
      </Foot>
    </>
  )
}

function Toggle(props: { label: string; desc?: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      className={'toggle' + (props.on ? ' on' : '')}
      role="switch"
      aria-checked={props.on}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.on)}
    >
      <span className="toggle-text">
        <span className="toggle-label">{props.label}</span>
        {props.desc && <span className="toggle-desc">{props.desc}</span>}
      </span>
      <span className="switch" aria-hidden />
    </button>
  )
}

async function findScratches() {
  const e = current()
  if (!e) return
  await runTask(
    '正在找划痕',
    async () => {
      const r = await window.api.scratches(e.data)
      if (!r.count) {
        notify('info', '没找到明显的划痕，可以用画笔涂出要修的地方。')
        return
      }
      await drawMaskPng(r.data)
      useStore.setState({ maskDirty: true })
      notify('info', '已标出划痕和污点，漏掉的可以用画笔补涂。')
    },
    undefined,
    true
  )
}

async function runRestore() {
  const e = current()
  if (!e) return
  const s = useStore.getState()
  const o = s.restore
  const mask = o.scratch && s.maskDirty ? await maskPng() : null
  await runTask(
    '正在修复照片',
    async () => {
      const r = await window.api.restore(e.data, mask, {
        color: o.color,
        face: o.face && !!s.info?.models.faceRestore,
        faceStrength: o.faceStrength / 100,
        scale: o.scale
      })
      clearMask()
      pushResult('修复', r)
      if (o.face && !r.faces) notify('info', '修复完成。照片里没找到人脸，人脸修复这一步跳过了。')
    },
    'restore'
  )
}

function RestorePanel() {
  const o = useStore((s) => s.restore)
  const painted = useStore((s) => s.maskDirty)
  const busy = useStore((s) => s.busy)
  const e = useStore((s) => s.history[s.index])
  const lamaOk = useStore((s) => s.info?.models.lama ?? true)
  const faceOk = useStore((s) => s.info?.models.faceRestore ?? true)
  const upOk = useStore((s) => s.info?.models.upscale ?? true)
  const scratchReady = o.scratch && painted
  const any = scratchReady || o.color || (o.face && faceOk) || o.scale > 1
  const outPx = e && o.scale > 1 ? e.width * e.height * o.scale * o.scale : 0
  const maxOut = useStore((s) => s.info?.hw.limits.maxOutPixels ?? 100e6)
  return (
    <>
      <div className="inspector-body">
        <Section title="划痕和污点">
          <Toggle label="去划痕" desc="补上折痕、划伤、霉点和灰尘" on={o.scratch} disabled={!lamaOk} onChange={(scratch) => setRestore({ scratch })} />
          {o.scratch && (
            <>
              <button className="btn ghost wide" disabled={!!busy || !e} onClick={findScratches}>
                <ScanSearch size={16} />
                自动找划痕
              </button>
              <div className="hint">找到的地方会标成红色。漏掉的用画笔补涂，标错的点左下角按钮清掉重来。</div>
            </>
          )}
        </Section>
        {o.scratch && <BrushSize />}
        <Section title="人脸">
          <Toggle
            label="修复人脸"
            desc={faceOk ? '让模糊的五官重新清晰，是 AI 推测的细节' : '缺少人脸修复模型文件'}
            on={o.face && faceOk}
            disabled={!faceOk}
            onChange={(face) => setRestore({ face })}
          />
          {o.face && faceOk && <Slider label="修复程度" value={o.faceStrength} min={10} max={100} unit="%" onChange={(faceStrength) => setRestore({ faceStrength })} />}
        </Section>
        <Section title="颜色">
          <Toggle label="自动调色" desc="去掉发黄、褪色，拉回对比度" on={o.color} onChange={(color) => setRestore({ color })} />
        </Section>
        <Section title="放大">
          <Segmented
            value={upOk ? o.scale : 1}
            options={[
              { value: 1, label: '不放大' },
              { value: 2, label: '2×' },
              { value: 4, label: '4×' }
            ]}
            onChange={(scale) => upOk && setRestore({ scale })}
          />
          {e && o.scale > 1 && (
            <div className="hint">
              输出 <span className="num">{e.width * o.scale} × {e.height * o.scale}</span>。老照片扫描件一般比较小，放大后人脸修复效果更好。
            </div>
          )}
        </Section>
      </div>
      <Foot tool="restore">
        <div className="foot-row">
          <button
            className="btn ghost square"
            disabled={!painted}
            title="清除标出的划痕"
            onClick={() => {
              clearMask()
              useStore.setState({ maskDirty: false })
            }}
          >
            <RotateCcw size={16} />
          </button>
          <button className="btn blade grow" disabled={!any || !!busy || !e} onClick={async () => (await sizeOk(outPx, maxOut)) && runRestore()}>
            开始修复
          </button>
        </div>
        {o.scratch && !painted && <div className="foot-note">还没标出划痕，这次只做其他几项</div>}
      </Foot>
    </>
  )
}

function ErasePanel() {
  return (
    <>
      <div className="inspector-body">
        <BrushSize />
        <p className="tip">把想去掉的东西连同它的影子一起涂满。按住空格可以拖动画面，滚轮缩放。</p>
      </div>
      <MaskFoot tool="erase" cta="消除涂抹区域" />
    </>
  )
}

// Two nested frames drawn to scale: the current size inside the output size.
function SizeCompare({ w, h, scale }: { w: number; h: number; scale: number }) {
  const k = Math.min(270 / w, 132 / h)
  const W = Math.round(w * k)
  const H = Math.round(h * k)
  return (
    <div className="size-compare">
      <div className="size-frame out" style={{ width: W, height: H }}>
        <div className="size-frame in" style={{ width: W / scale, height: H / scale }} />
        <span className="size-label out num">
          {w * scale} × {h * scale}
        </span>
      </div>
      <div className="size-legend">
        <span>
          <i className="dot in" />
          现在 <span className="num">{w} × {h}</span>
        </span>
        <span>
          <i className="dot out" />
          放大后
        </span>
      </div>
    </div>
  )
}

function UpscalePanel() {
  const u = useStore((s) => s.upscale)
  const e = useStore((s) => s.history[s.index])
  const busy = useStore((s) => s.busy)
  const ok = useStore((s) => s.info?.models.upscale ?? true)
  const faceOk = useStore((s) => s.info?.models.faceRestore ?? true)
  const outW = e ? e.width * u.scale : 0
  const outH = e ? e.height * u.scale : 0
  const maxOut = useStore((s) => s.info?.hw.limits.maxOutPixels ?? 100e6)
  const run = async () => {
    if (!e) return
    if (!ok) return missing()
    if (!(await sizeOk(outW * outH, maxOut))) return
    runTask(
      `正在放大 ${u.scale} 倍`,
      async () => {
        const r = await window.api.upscale(e.data, { ...u, face: u.face && faceOk && u.model === 'photo' })
        pushResult(`放大 ${u.scale}×`, r)
      },
      'upscale'
    )
  }
  return (
    <>
      <div className="inspector-body">
        <Section title="图片类型">
          <Segmented
            value={u.model}
            options={[
              { value: 'photo', label: '照片' },
              { value: 'anime', label: '动漫插画' }
            ]}
            onChange={(v) => useStore.setState({ upscale: { ...u, model: v } })}
          />
        </Section>
        <Section title="放大倍数">
          <Segmented
            value={u.scale}
            options={[
              { value: 2, label: '2×' },
              { value: 4, label: '4×' }
            ]}
            onChange={(v) => useStore.setState({ upscale: { ...u, scale: v } })}
          />
        </Section>
        {u.model === 'photo' && (
          <Section title="人脸">
            <Toggle
              label="人脸增强"
              desc={faceOk ? '放大后再把人脸五官修清楚，适合合影和小头像' : '缺少人脸修复模型文件'}
              on={u.face && faceOk}
              disabled={!faceOk}
              onChange={(face) => useStore.setState({ upscale: { ...u, face } })}
            />
          </Section>
        )}
        {e && <SizeCompare w={e.width} h={e.height} scale={u.scale} />}
      </div>
      <Foot tool="upscale">
        <button className="btn blade grow" disabled={!!busy} onClick={run}>
          开始放大
        </button>
      </Foot>
    </>
  )
}

const SIZE_FORMATS: { value: 'jpg' | 'png' | 'webp'; label: string; hint: string }[] = [
  { value: 'jpg', label: 'JPG', hint: '体积最容易控制，几乎所有平台都支持。透明部分会铺成白色。' },
  { value: 'png', label: 'PNG', hint: '保留透明。超过上限时会减少颜色数，再不够才缩小尺寸。' },
  { value: 'webp', label: 'WebP', hint: '同样画质下体积最小，保留透明，但部分平台不接受。' }
]

const SIZE_PRESETS: { label: string; kb: number }[] = [
  { label: '100 KB', kb: 100 },
  { label: '200 KB', kb: 200 },
  { label: '500 KB', kb: 500 },
  { label: '1 MB', kb: 1024 },
  { label: '2 MB', kb: 2048 },
  { label: '5 MB', kb: 5120 }
]

function KbField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="kb-field">
      <span className="kb-label">{label}</span>
      <span className="kb-box">
        <input
          className="num"
          inputMode="decimal"
          placeholder="不限"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, ''))}
        />
        <em>KB</em>
      </span>
    </label>
  )
}

function SizePanel() {
  const z = useStore((s) => s.sizing)
  const e = useStore((s) => s.history[s.index])
  const busy = useStore((s) => s.busy)
  const set = (patch: Partial<typeof z>) => useStore.setState({ sizing: { ...z, ...patch } })
  const min = Number(z.minKB) || 0
  const max = Number(z.maxKB) || 0
  const bad = min > 0 && max > 0 && min > max
  const empty = !min && !max
  const f = e?.vector ? undefined : e?.file
  const fmt = SIZE_FORMATS.find((o) => o.value === z.format)!
  return (
    <>
      <div className="inspector-body">
        <Section title="格式">
          <Segmented value={z.format} options={SIZE_FORMATS} onChange={(v) => set({ format: v })} />
          <div className="hint">{fmt.hint}</div>
        </Section>
        <Section title="体积范围">
          <div className="kb-range">
            <KbField label="不低于" value={z.minKB} onChange={(v) => set({ minKB: v })} />
            <KbField label="不高于" value={z.maxKB} onChange={(v) => set({ maxKB: v })} />
          </div>
          <div className="kb-presets">
            {SIZE_PRESETS.map((p) => (
              <button key={p.kb} className={'chip' + (max === p.kb ? ' on' : '')} onClick={() => set({ maxKB: String(p.kb) })}>
                ≤ {p.label}
              </button>
            ))}
          </div>
          <div className="hint">留空表示不限，1 MB = 1024 KB。</div>
        </Section>
        {f && (
          <Section title="结果">
            <div className="size-result">
              <div className="size-big num">{formatBytes(f.bytes)}</div>
              <dl>
                <dt>尺寸</dt>
                <dd>
                  <span className="num">
                    {f.width} × {f.height}
                  </span>
                  {f.scale >= 0.999 ? '，原尺寸' : `，缩小到 ${Math.round(f.scale * 100)}%`}
                </dd>
                <dt>画质</dt>
                <dd>{f.ext === 'png' && f.quality >= 100 ? '无损' : <span className="num">{f.quality}</span>}</dd>
                {f.padded > 0 && (
                  <>
                    <dt>补足</dt>
                    <dd>
                      画质已到最高，用文件注释补了 <span className="num">{formatBytes(f.padded)}</span>，不影响画面
                    </dd>
                  </>
                )}
              </dl>
            </div>
          </Section>
        )}
        <p className="tip">先保持原尺寸调整画质，画质降到 60 还超过上限时才缩小尺寸。画面显示的就是导出后的效果。</p>
      </div>
      <Foot tool="size">
        <div className="foot-row">
          {f && (
            <button className="btn ghost" disabled={!!busy} onClick={exportCurrent} title="按这个体积原样导出">
              <Download size={15} />
              导出
            </button>
          )}
          <button
            className="btn blade grow"
            disabled={!!busy || empty || !e}
            onClick={() => (bad ? notify('warn', '「不低于」比「不高于」还大，请检查一下这两个数。', { title: '体积范围不对' }) : runFitSize())}
          >
            {f ? '重新调整' : '调整体积'}
          </button>
        </div>
        {empty && <div className="foot-note">先填写体积上限或下限</div>}
      </Foot>
    </>
  )
}

const ASPECTS: { value: Aspect; label: string }[] = [
  { value: 'free', label: '自由' },
  { value: 'orig', label: '原比例' },
  { value: '1:1', label: '1:1' },
  { value: '4:3', label: '4:3' },
  { value: '3:4', label: '3:4' },
  { value: '3:2', label: '3:2' },
  { value: '2:3', label: '2:3' },
  { value: '16:9', label: '16:9' },
  { value: '9:16', label: '9:16' }
]

const ADJUSTS: { key: 'brightness' | 'contrast' | 'saturation' | 'warmth'; label: string }[] = [
  { key: 'brightness', label: '亮度' },
  { key: 'contrast', label: '对比度' },
  { key: 'saturation', label: '饱和度' },
  { key: 'warmth', label: '色温' }
]

// Slider centred on 0; double-click puts it back.
function Bipolar(props: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void }) {
  const { label, value, min, max, step = 1, unit = '' } = props
  const pct = (v: number) => `${((v - min) / (max - min)) * 100}%`
  const lo = pct(Math.min(0, value))
  const hi = pct(Math.max(0, value))
  const shown = step < 1 ? value.toFixed(1) : String(value)
  return (
    <div className="adjust">
      <div className="adjust-head">
        <span>{label}</span>
        <span className={'num' + (value === 0 ? ' zero' : '')}>
          {value > 0 ? '+' : ''}
          {shown}
          {unit}
        </span>
      </div>
      <input
        type="range"
        className="bipolar"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        title="双击复位"
        onChange={(e) => props.onChange(Number(e.target.value))}
        onDoubleClick={() => props.onChange(0)}
        style={{ ['--lo' as string]: lo, ['--hi' as string]: hi }}
      />
    </div>
  )
}

function EditPanel() {
  const p = useStore(editParams)
  const e = useStore((s) => s.history[s.index])
  const busy = useStore((s) => s.busy)
  const W = e?.width ?? 0
  const H = e?.height ?? 0
  const o = oriented(W, H, p.rot)
  const c = p.crop ? roundRect(p.crop) : { w: o.w, h: o.h }
  const changed = !!e && hasChanges(p, W, H)
  return (
    <>
      <div className="inspector-body">
        <Section title="旋转与翻转">
          <div className="icon-row">
            <button onClick={() => rotateEdit(-1)} title="逆时针旋转 90°">
              <RotateCcw size={17} />
              向左转
            </button>
            <button onClick={() => rotateEdit(1)} title="顺时针旋转 90°">
              <RotateCw size={17} />
              向右转
            </button>
            <button className={p.flipH ? 'on' : ''} onClick={() => flipEdit(true)} title="左右镜像">
              <FlipHorizontal2 size={17} />
              水平翻转
            </button>
            <button className={p.flipV ? 'on' : ''} onClick={() => flipEdit(false)} title="上下镜像">
              <FlipVertical2 size={17} />
              垂直翻转
            </button>
          </div>
          <Bipolar label="拉直" value={p.angle} min={-45} max={45} step={0.1} unit="°" onChange={(v) => setEdit({ angle: v })} />
        </Section>
        <Section
          title="裁剪"
          aside={
            <button className="link-btn" disabled={!p.crop} onClick={() => setEdit({ crop: null, aspect: 'free' })}>
              不裁剪
            </button>
          }
        >
          <div className="aspects">
            {ASPECTS.map((a) => (
              <button key={a.value} className={'chip' + (p.aspect === a.value ? ' on' : '')} onClick={() => setAspect(a.value)}>
                {a.label}
              </button>
            ))}
          </div>
          <div className="crop-info">
            <span>{p.crop ? '裁剪后' : '在图上拖动框选'}</span>
            <span className="num">
              {c.w} × {c.h}
            </span>
          </div>
        </Section>
        <Section
          title="调整"
          aside={
            <button
              className="link-btn"
              disabled={ADJUSTS.every((a) => p[a.key] === 0)}
              onClick={() => setEdit({ brightness: 0, contrast: 0, saturation: 0, warmth: 0 })}
            >
              复位
            </button>
          }
        >
          {ADJUSTS.map((a) => (
            <Bipolar key={a.key} label={a.label} value={p[a.key]} min={-100} max={100} onChange={(v) => setEdit({ [a.key]: v })} />
          ))}
        </Section>
      </div>
      <Foot tool="edit">
        <div className="foot-row">
          <button className="btn ghost" disabled={!changed || !!busy} onClick={resetEdit} title="放弃所有未应用的修改">
            <RotateCcw size={15} />
            重置
          </button>
          <button className="btn blade grow" disabled={!changed || !!busy} onClick={applyEdit}>
            <Check size={16} />
            应用编辑
          </button>
        </div>
      </Foot>
    </>
  )
}

function CardSlot({ side, label, optional }: { side: 'front' | 'back'; label: string; optional?: boolean }) {
  const card = useStore((s) => s.idCopy[side])
  const e = useStore((s) => s.history[s.index])
  const busy = useStore((s) => s.busy)
  return (
    <Section title={label} aside={optional ? <span className="value">可不放</span> : undefined}>
      {card ? (
        <div className="card-slot filled">
          <img src={card.url} alt="" />
          <span className="card-slot-name" title={card.name}>
            {card.name}
          </span>
          <button className="btn ghost square" title="换一张" onClick={() => setIdCopySide(side, null)}>
            <X size={15} />
          </button>
        </div>
      ) : (
        <div className="foot-row">
          <button className="btn ghost grow" disabled={!e || !!busy} onClick={() => e && setIdCopySide(side, { data: e.data, name: e.label === '原图' ? '当前图片' : e.label })}>
            用当前图片
          </button>
          <button className="btn ghost grow" disabled={!!busy} onClick={() => pickIdCopySide(side)}>
            <ImagePlus size={15} />
            选择图片
          </button>
        </div>
      )}
    </Section>
  )
}

function IdCopyPanel() {
  const o = useStore((s) => s.idCopy)
  const busy = useStore((s) => s.busy)
  return (
    <>
      <div className="inspector-body">
        <p className="tip">身份证、银行卡、驾驶证等卡片，正反面按原大排在一张 A4 上，直接打印就是复印件。拍照时尽量平放、拍全四个角。</p>
        <CardSlot side="front" label="正面" />
        <CardSlot side="back" label="反面" optional />
        <Section title="效果">
          <Segmented
            value={o.mode}
            options={[
              { value: 'original', label: '原色' },
              { value: 'enhance', label: '增强' },
              { value: 'gray', label: '灰度' }
            ]}
            onChange={(mode) => useStore.setState({ idCopy: { ...o, mode } })}
          />
        </Section>
        <Section title="用途水印">
          <input
            className="wm-text"
            value={o.note}
            placeholder="例如：仅供办理入职使用"
            maxLength={30}
            onChange={(ev) => useStore.setState({ idCopy: { ...o, note: ev.target.value } })}
          />
          <div className="hint">写明用途，复印件被拿去做别的事就不作数。留空则不加。</div>
        </Section>
      </div>
      <Foot tool="idcopy">
        <button className="btn blade grow" disabled={!o.front || !!busy} onClick={runIdCopy}>
          <Check size={16} />
          生成复印件
        </button>
        {!o.front && <div className="foot-note">先放入正面照片</div>}
      </Foot>
    </>
  )
}

function ScanPanel() {
  const tab = useStore((s) => s.scanTab)
  return (
    <>
      <div className="inspector-tabs">
        <Segmented
          value={tab}
          options={[
            { value: 'doc', label: '扫描文件' },
            { value: 'id', label: '证件复印' }
          ]}
          onChange={(scanTab) => useStore.setState({ scanTab })}
        />
      </div>
      {tab === 'doc' ? <ScanDocPanel /> : <IdCopyPanel />}
    </>
  )
}

const SCAN_MODES: { value: ScanMode; label: string; hint: string }[] = [
  { value: 'enhance', label: '增强', hint: '纸面变白、文字加深，保留印章和彩色内容。' },
  { value: 'gray', label: '灰度', hint: '去掉颜色，适合打印和存档。' },
  { value: 'bw', label: '黑白', hint: '只留黑和白，文字最清楚，文件也最小。' },
  { value: 'original', label: '原色', hint: '只拉平和修正倾斜，不改颜色。' }
]

function ScanDocPanel() {
  const e = useStore((s) => s.history[s.index])
  const sc = useStore(currentScan)
  const o = useStore((s) => s.scanOpts)
  const busy = useStore((s) => s.busy)
  const set = (patch: Partial<typeof o>) => useStore.setState({ scanOpts: { ...o, ...patch } })
  const full = !!sc && !!e && sc.quad.join() === [0, 0, e.width, 0, e.width, e.height, 0, e.height].join()
  return (
    <>
      <div className="inspector-body">
        <Section title="文件边缘">
          <div className="scan-status">
            {!sc ? '正在查找…' : sc.found ? '已找到文件边缘' : full ? '处理整张图' : '已手动调整边缘'}
          </div>
          <div className="foot-row">
            <button className="btn ghost grow" disabled={!!busy || !e} onClick={() => detectScan(true)}>
              <Crosshair size={15} />
              重新检测
            </button>
            <button className="btn ghost grow" disabled={!!busy || !e || full} onClick={fullScanQuad}>
              <Maximize size={15} />
              整张图
            </button>
          </div>
          <div className="hint">可拖动图上的四个角点微调。</div>
        </Section>
        <Section title="倾斜">
          <Segmented
            value={o.deskew ? 1 : 0}
            options={[
              { value: 1, label: '自动修正' },
              { value: 0, label: '不修正' }
            ]}
            onChange={(v) => set({ deskew: v === 1 })}
          />
        </Section>
        <Section title="效果">
          <Segmented value={o.mode} options={SCAN_MODES} onChange={(v) => set({ mode: v })} />
          <div className="hint">{SCAN_MODES.find((m) => m.value === o.mode)!.hint}</div>
        </Section>
      </div>
      <Foot tool="scan">
        <div className="foot-row">
          <button className="btn blade grow" disabled={!!busy || !e} onClick={runScan}>
            <Check size={16} />
            开始处理
          </button>
        </div>
      </Foot>
    </>
  )
}

function IdPhotoPanel() {
  const e = useStore((s) => s.history[s.index])
  const madeFrom = useStore((s) => (e ? s.idResults[e.id] : undefined))
  const st = useStore(currentIdPrep)
  const o = useStore((s) => s.idOpts)
  const busy = useStore((s) => s.busy)
  const faceOk = useStore((s) => s.info?.models.face ?? true)
  const prep = st?.prep ?? null
  const custom = !ID_BGS.some((b) => b.value === o.bg)
  const preset = idPreset(o.preset)
  const layout = sheetLayout(preset)

  if (madeFrom != null) {
    return (
      <>
        <div className="inspector-body">
          <Section title="证件照已生成">
            <p className="id-done">
              {e.width} × {e.height} 像素，300 dpi。导出后可直接打印或上传。
            </p>
          </Section>
        </div>
        <Foot tool="idphoto">
          <div className="foot-row">
            <button className="btn ghost grow" disabled={!!busy} onClick={backToIdSource}>
              <SlidersHorizontal size={15} />
              返回调整
            </button>
            <button className="btn blade grow" disabled={!!busy} onClick={exportCurrent}>
              <Download size={15} />
              导出
            </button>
          </div>
        </Foot>
      </>
    )
  }

  return (
    <>
      <div className="inspector-body">
        <Section title="人像">
          <div className="scan-status">
            {!faceOk
              ? '缺少人脸识别模型'
              : !st
                ? '正在识别人脸…'
                : prep
                  ? `已识别人脸${Math.abs(prep.angle) >= 0.5 ? `，已摆正 ${Math.abs(prep.angle).toFixed(1)}°` : ''}`
                  : '没有可用的人像'}
          </div>
          {st && !prep && (
            <div className="foot-row">
              <button className="btn ghost grow" disabled={!!busy || !e} onClick={() => prepareIdPhoto(true)}>
                <Crosshair size={15} />
                重新识别
              </button>
            </div>
          )}
        </Section>
        <Section title="尺寸" aside={<span className="value num">{preset.w} × {preset.h}</span>}>
          <div className="id-presets">
            {ID_PRESETS.map((p) => (
              <button key={p.id} className={'id-preset' + (o.preset === p.id ? ' on' : '')} onClick={() => setIdOpts({ preset: p.id })}>
                <span className="id-name">{p.label}</span>
                <span className="id-mm num">{p.mm}</span>
              </button>
            ))}
          </div>
        </Section>
        <Section title="底色" aside={<span className="value">{ID_BGS.find((b) => b.value === o.bg)?.label ?? o.bg.toUpperCase()}</span>}>
          <div className="swatches">
            {ID_BGS.map((b) => (
              <button
                key={b.value}
                title={b.label}
                className={'swatch' + (o.bg === b.value ? ' on' : '')}
                style={{ background: b.value }}
                onClick={() => setIdOpts({ bg: b.value })}
              />
            ))}
            <label className={'swatch custom' + (custom ? ' on' : '')} title="自定义颜色" style={custom ? { background: o.bg } : undefined}>
              <input type="color" value={custom ? o.bg : '#5b9bd5'} onChange={(ev) => setIdOpts({ bg: ev.target.value })} />
            </label>
          </div>
        </Section>
        <Section title="构图">
          <Bipolar label="人像大小" value={o.size} min={-20} max={20} unit="%" onChange={(v) => setIdOpts({ size: v })} />
          <Bipolar label="上下位置" value={o.offset} min={-10} max={10} unit="%" onChange={(v) => setIdOpts({ offset: v })} />
          <div className="hint">已按标准自动对齐头顶和下巴，一般不用调。双击滑块复位。</div>
        </Section>
        <Section title="美颜">
          <Slider label="磨皮" value={o.smooth} min={0} max={100} onChange={(v) => setIdOpts({ smooth: v })} />
          <Slider label="提亮" value={o.whiten} min={0} max={100} onChange={(v) => setIdOpts({ whiten: v })} />
          <div className="hint">只处理皮肤，不改五官和脸型。</div>
        </Section>
        <Section title="输出">
          <Segmented
            value={o.sheet ? 1 : 0}
            options={[
              { value: 0, label: '单张' },
              { value: 1, label: '6 寸排版' }
            ]}
            onChange={(v) => setIdOpts({ sheet: v === 1 })}
          />
          <div className="hint">
            {o.sheet ? `一张 6 寸相纸排 ${layout.cols * layout.rows} 张，带裁切线，可直接冲印。` : '单张照片，300 dpi，适合网上报名上传。'}
          </div>
        </Section>
      </div>
      <Foot tool="idphoto">
        <div className="foot-row">
          <button className="btn blade grow" disabled={!!busy || !prep} onClick={applyIdPhoto}>
            <IdCard size={16} />
            生成证件照
          </button>
        </div>
      </Foot>
    </>
  )
}

function VectorPanel() {
  const z = useStore((s) => s.vector)
  const e = useStore((s) => s.history[s.index])
  const busy = useStore((s) => s.busy)
  const ok = useStore((s) => s.info?.models.vector ?? true)
  const v = e?.vector
  const small = !!e && !v && Math.max(e.width, e.height) < 500
  // On a vector result, new settings redraw it after a short pause.
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const t = setTimeout(() => {
      if (current()?.vector && !useStore.getState().busy) runVectorize(true)
    }, 450)
    return () => clearTimeout(t)
  }, [z])
  const run = () => (ok ? runVectorize() : missing())
  const goto = (tool: Tool) => useStore.setState({ tool })
  return (
    <>
      <div className="inspector-body">
        <Section title="模式">
          <Segmented
            value={z.mode}
            options={[
              { value: 'color', label: '彩色' },
              { value: 'bw', label: '黑白' }
            ]}
            onChange={(mode) => setVector({ mode })}
          />
          <div className="hint">{z.mode === 'color' ? '保留原来的颜色，适合标志、图标、插画' : '只分黑白两色，适合线稿、签名、印章和文字'}</div>
        </Section>
        {z.mode === 'color' && (
          <Section
            title="颜色数量"
            aside={
              <button className={'chip' + (z.colors === 0 ? ' on' : '')} onClick={() => setVector({ colors: z.colors === 0 ? 8 : 0 })}>
                自动
              </button>
            }
          >
            {z.colors === 0 ? (
              <div className="hint">按图里的主要颜色自动决定{v ? `，这次用了 ${v.colors} 种` : ''}。</div>
            ) : (
              <Slider label="颜色" value={z.colors} min={2} max={32} onChange={(colors) => setVector({ colors })} />
            )}
          </Section>
        )}
        <Section title="效果">
          <Slider label="细节" value={z.detail} min={0} max={100} onChange={(detail) => setVector({ detail })} />
          <Slider label="平滑" value={z.smooth} min={0} max={100} onChange={(smooth) => setVector({ smooth })} />
          <Segmented
            value={z.straight ? 'line' : 'curve'}
            options={[
              { value: 'curve', label: '曲线' },
              { value: 'line', label: '直线' }
            ]}
            onChange={(o) => setVector({ straight: o === 'line' })}
          />
          <div className="hint">细节低会去掉小斑点；直线适合像素图、二维码和棱角分明的图标。</div>
          <button className="link-btn" onClick={() => setVector(VECTOR_DEFAULTS)}>
            恢复默认
          </button>
        </Section>
        {v && e.file && (
          <Section title="结果">
            <div className="size-result">
              <div className="size-big num">{formatBytes(e.file.bytes)}</div>
              <dl>
                <dt>形状</dt>
                <dd>
                  <span className="num">{v.paths}</span> 个
                </dd>
                <dt>颜色</dt>
                <dd>
                  <span className="num">{v.colors}</span> 种
                </dd>
                <dt>尺寸</dt>
                <dd>
                  <span className="num">
                    {e.width} × {e.height}
                  </span>
                  ，可无损放大到任意大小
                </dd>
              </dl>
            </div>
            {v.photoLike && <div className="hint">细节很多，像是照片。可以减少颜色、降低细节，或换黑白模式。</div>}
          </Section>
        )}
        <p className="tip">
          有背景的标志可以先用
          <button className="link" onClick={() => goto('cutout')}>
            抠图
          </button>
          去掉背景，矢量图会保留透明。
          {small && (
            <>
              这张图比较小，先用
              <button className="link" onClick={() => goto('upscale')}>
                高清
              </button>
              放大，轮廓会更平滑。
            </>
          )}
        </p>
      </div>
      <Foot tool="vector">
        <div className="foot-row">
          {v && (
            <button className="btn ghost" disabled={!!busy} onClick={exportCurrent} title="导出 SVG 矢量图">
              <Download size={15} />
              导出 SVG
            </button>
          )}
          <button className="btn blade grow" disabled={!!busy || !e} onClick={run}>
            {v ? '重新转换' : '转换为矢量图'}
          </button>
        </div>
      </Foot>
    </>
  )
}

export function Inspector() {
  const tool = useStore((s) => s.tool)
  const hasImage = useStore((s) => s.index >= 0)
  return (
    <aside className={'inspector' + (hasImage ? '' : ' disabled')}>
      {tool === 'edit' && <EditPanel />}
      {tool === 'scan' && <ScanPanel />}
      {tool === 'cutout' && <CutoutPanel />}
      {tool === 'idphoto' && <IdPhotoPanel />}
      {tool === 'watermark' && <WatermarkPanel />}
      {tool === 'mosaic' && <MosaicPanel />}
      {tool === 'erase' && <ErasePanel />}
      {tool === 'restore' && <RestorePanel />}
      {tool === 'upscale' && <UpscalePanel />}
      {tool === 'size' && <SizePanel />}
      {tool === 'vector' && <VectorPanel />}
    </aside>
  )
}
