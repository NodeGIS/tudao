import { WandSparkles, Grid3x3, IdCard, Stamp, Eraser, Maximize2, ScanLine, Scissors, Shrink, SlidersHorizontal, PenTool } from 'lucide-react'
import type { Tool } from './store'

export const TOOLS: { id: Tool; label: string; icon: typeof Scissors; desc: string }[] = [
  { id: 'edit', label: '编辑', icon: SlidersHorizontal, desc: '旋转、裁剪，调整亮度、对比度、饱和度和色温。' },
  { id: 'scan', label: '扫描', icon: ScanLine, desc: '找出文件边缘并拉平，修正倾斜，让纸面变白、文字更清楚。' },
  { id: 'cutout', label: '抠图', icon: Scissors, desc: '自动识别主体，去掉背景或换成纯色。' },
  { id: 'idphoto', label: '证件照', icon: IdCard, desc: '自动识别人脸，换底色，裁成一寸、二寸等标准尺寸，可排版打印。' },
  { id: 'watermark', label: '水印', icon: Stamp, desc: '去掉图上的水印和文字，或者给图片加上自己的文字、Logo 水印。' },
  { id: 'mosaic', label: '马赛克', icon: Grid3x3, desc: '给人脸、车牌打上马赛克，或者用 AI 把打了码的人脸还原出来。' },
  { id: 'erase', label: 'AI 消除', icon: Eraser, desc: '涂抹路人、杂物，让它们从画面里消失。' },
  { id: 'restore', label: '修复', icon: WandSparkles, desc: '修复老照片：去划痕污点，去发黄，放大，让模糊的人脸变清楚。' },
  { id: 'upscale', label: '高清', icon: Maximize2, desc: '把小图放大 2 倍或 4 倍，补回清晰细节。' },
  { id: 'size', label: '体积', icon: Shrink, desc: '把文件压到平台要求的体积范围内，尽量保留原尺寸。' },
  { id: 'vector', label: '矢量', icon: PenTool, desc: '把标志、图标、线稿转成 SVG 矢量图，放大多少倍都清晰。' }
]

export const toolById = (id: Tool) => TOOLS.find((t) => t.id === id)!
