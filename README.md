<div align="center">

<img src="resources/icon.png" width="96" alt="图刀图标">

# 图刀 TuDao

### 拿起“图刀”，立地成图

**本地 AI 图片工作台：抠图、证件照、去水印、AI 消除、老照片修复、高清放大，全部在你的电脑上完成。**

简体中文 · [English](README.en.md)

![平台](https://img.shields.io/badge/平台-Windows%2010%2F11%20·%20macOS%2011%2B-2f2f33)
![版本](https://img.shields.io/badge/版本-1.0.0-f5c400)
![离线](https://img.shields.io/badge/图片-不上传-3a7d44)
[![许可证 MIT-FC 1.0](https://img.shields.io/badge/license-MIT--FC%201.0-C05F3C)](LICENSE)

**[下载 Windows 安装版](https://github.com/NodeGIS/tudao/releases/download/v1.0.0/TuDao-1.0.0-win-x64-setup.exe) · [Windows 绿色版](https://github.com/NodeGIS/tudao/releases/download/v1.0.0/TuDao-1.0.0-win-x64.zip) · [下载 Mac 版](https://github.com/NodeGIS/tudao/releases/download/v1.0.0/TuDao-1.0.0-mac-arm64.dmg)**

<img src="docs/screenshots/cutout.jpg" alt="图刀抠图界面" width="900">

</div>

## 为什么是图刀

- **图片不离开电脑。** 所有 AI 模型都在本机运行，不联网、不注册、不上传，适合证件、合同、家庭照片这类不想交给网站的图。
- **一个软件做完常见修图。** 十一个工具共用一套画布和历史记录，每一步都能撤销、对比、回到任意一步。
- **打开就能用。** Windows 提供安装版和免安装绿色版。各版本都内置模型，无需单独下载。
- **有显卡就用显卡。** Windows 用 DirectML（NVIDIA、AMD、Intel 显卡都支持），Mac 用 Core ML；没有可用显卡时自动改用处理器。

## 功能

| 工具 | 能做什么 |
|---|---|
| 编辑 | 旋转、翻转、拉直、按比例裁剪，调亮度、对比度、饱和度、色温 |
| 扫描 | 把拍的文件、单据、书页拉平成扫描件；证件复印，按原大排在 A4 上 |
| 抠图 | 三种模型（精细、快速、人像），点选或画笔修正；一键生成商品主图、虚化背景、贴纸 |
| 证件照 | 自动识别人脸、摆正、抠图、换底色，一寸二寸等 8 种标准尺寸，6 寸排版直接冲印 |
| 水印 | 自动识别并去除文字水印；添加文字或 Logo 水印，单个或斜向铺满 |
| 马赛克 | 框选或一键选中人脸、文字打码；AI 还原马赛克区域 |
| AI 消除 | 涂抹路人、杂物，用周围画面自然补上 |
| 修复 | 老照片去划痕和污点、修复人脸、去发黄，可同时放大 |
| 高清 | 照片或动漫图放大 2× / 4×，可选人脸增强 |
| 体积 | 把文件压到平台要求的大小范围内，尽量保留原尺寸 |
| 矢量 | 把标志、图标、线稿转成 SVG 矢量图，彩色或黑白，放大多少倍都清晰 |

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/id-photo.jpg" alt="证件照"><p align="center">证件照：识别人脸，换底色，标准尺寸</p></td>
    <td width="50%"><img src="docs/screenshots/id-sheet.jpg" alt="证件照排版"><p align="center">6 寸相纸排版，带裁切线</p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/blur-background.jpg" alt="虚化背景"><p align="center">抠图后一键虚化背景</p></td>
    <td width="50%"><img src="docs/screenshots/restore.jpg" alt="模拟老照片修复前后对比"><p align="center">老照片修复：左侧为模拟受损图，右侧为修复结果</p></td>
  </tr>
</table>

演示人像由 AI 生成，未以特定真人为原型。老照片示例由测试脚本模拟划痕和褪色，再用图刀的画笔标出受损区域并运行修复。

## 下载安装

在 [最新版本](https://github.com/NodeGIS/tudao/releases/latest) 的 **Assets** 中选择一个适合你电脑的文件。无需下载 GitHub 自动生成的 Source code 压缩包。

| 平台 | 选择文件 | 安装或启动 |
| --- | --- | --- |
| Windows 10 / 11 x64 安装版 | `*-win-x64-setup.exe` | 双击安装，之后从开始菜单打开 |
| Windows 10 / 11 x64 绿色版 | `*-win-x64.zip` | 完整解压到可写目录，打开 `TuDao.exe`。保留旁边的 `portable.txt`，设置和缓存会保存在 `data/` |
| macOS 11 及以上，Apple 芯片 | `*-mac-arm64.dmg` | 打开磁盘映像，把 TuDao 拖入「应用程序」 |

本版 Windows 安装包未进行代码签名，Mac 版未经 Apple 公证。请从本仓库下载并核对发布页的 SHA-256。若 macOS 提示无法验证开发者，请参考 [Apple 的安全说明](https://support.apple.com/zh-cn/102445)。

### 电脑配置

| 配置 | 表现 |
|---|---|
| 内存 8 GB 以上、4 核以上 | 全部功能正常使用 |
| 内存 4–8 GB 或 2–3 核 | 省资源模式：超过 2400 万像素的图片打开时自动缩小，放大结果上限 3600 万像素，抠图默认用“快速”模型 |
| 内存不到 4 GB 或单核 | 启动时提示“配置太低”，可以选择仍然试用 |

耗时的处理都可以随时取消；处理中断（比如内存不够）时软件会自动恢复，不需要重启。

## 快捷键

Mac 上把 Ctrl 换成 ⌘。

| 快捷键 | 作用 |
|---|---|
| Ctrl+O / Ctrl+S | 打开 / 导出 |
| Ctrl+Z / Ctrl+Shift+Z | 撤销 / 重做 |
| Enter | 编辑工具里应用编辑 |
| C | 与原图对比 |
| [ / ] | 调整画笔大小 |
| 空格 + 拖动、滚轮 | 平移、缩放 |
| Ctrl+0 / Ctrl+1 | 适应窗口 / 100% |

## 功能说明

<details>
<summary>展开查看每个工具的详细用法</summary>

**编辑**：向左/向右转 90°、水平/垂直翻转、拉直（±45°，自动放大不留空角）；在图上拖出裁剪框，可选自由、原比例、1:1、4:3、3:2、16:9 等比例；亮度、对比度、饱和度、色温滑块双击复位。画面实时预览，点「应用编辑」（或回车）按原图分辨率生成一步新结果。

**扫描**：切到这个工具会自动找出纸张的四条边（光照不匀、有阴影也能找到），找不到时处理整张图；四个角可以拖动微调，「整张图」跳过裁边。处理时把纸面拉平、自动修正倾斜，效果可选：增强（纸面变白、保留颜色）、灰度、黑白（适合打印）、原色（只拉平不调色）。

**证件复印**：「扫描 → 证件复印」放入卡片正面（反面可不放），自动找边拉平，按原大（85.6 × 54 mm）排在一张 A4 上；可选原色、增强、灰度，可加斜向用途水印（如「仅供办理入职使用」）。导出后按「实际大小」打印即是复印件。

**抠图**：精细模型边缘最干净，发丝和毛绒细节最好；快速模型通用，适合商品图；人像模型专为人物训练。抠图后可以用两种方式修正，可以混着用，按顺序生效：
- 点选：左键点漏掉的部分把整块补回来，右键点多余的部分把整块去掉。
- 画笔：左键涂补回，右键涂去掉，适合细小的边角。

**一键成品**：抠好图后可直接生成商品主图（800 × 800 白底居中带投影）、虚化背景（人像模式效果）、贴纸（白色描边透明底）。

**证件照**：打开一张正面人像，自动识别人脸、摆正头部、抠出人物。选尺寸（一寸、小一寸、大一寸、二寸、小二寸、身份证、护照、美国签证）和底色，画面里就是最终效果；头顶和下巴按标准自动对齐，可微调人像大小和上下位置。美颜只处理皮肤（磨皮、提亮），不改五官和脸型。可以输出单张，或排成 6 寸相纸（带裁切线）直接冲印，导出的 PNG 带 300 dpi 标记。照片在肩膀处被裁掉时会自动补齐。

**去水印**：点「识别图中的文字和水印」，靠近边角的小字会自动选中，标题等大字默认保留；点方框可以切换，再点「去除水印」。也可以手动涂抹。

**加水印**：可以加文字或 Logo 图片，单个放在九宫格位置（或直接在图上拖动），也可以斜向铺满整张图；大小、不透明度、角度可调，设置会记住。

**马赛克**：「加马赛克」可框选或涂抹，也可以一键选中所有人脸或文字（车牌、手机号、单号等）；样式有像素块和模糊两种。「去马赛克」有两种方式：AI 还原会找出马赛克方块并抹平，再用人脸修复模型重画其中的人脸；直接抹掉则用周围画面补上。注意：马赛克里的细节已经丢失，AI 还原出的是「看起来合理」的样子，不是原来的人。

**AI 消除**：涂抹要去掉的路人、杂物、文字，用周围画面补上。

**修复**：自动找出老照片的划痕和污点（也可以用画笔补涂），用 AI 补上；人脸重画清楚，修复程度可调；自动调色去发黄；可选放大 2× / 4×。

**高清**：照片或动漫图放大 2× / 4×；照片可打开「人脸增强」，放大后把人脸五官修清楚，适合合影和小头像。

**体积**：选好格式（JPG / PNG / WebP），填「不低于」「不高于」，点「调整体积」。先保持原尺寸调画质，画质降到 60 还超过上限才缩小尺寸；最高画质仍低于下限时，用文件注释补足（不影响画面，WebP 不支持补足）。

**矢量**：选「彩色」或「黑白」，点「转换为矢量图」。颜色数量默认自动，按图里的主要颜色决定；「细节」调低会去掉小斑点，「平滑」调高线条更圆润；「直线」适合像素图和棱角分明的图标。转换后再调参数会直接重画，「导出 SVG」保存矢量文件。有背景的标志可以先抠图，透明部分会保留；小图先用「高清」放大，轮廓更平滑。照片不适合转矢量，软件会提示。

</details>

## 从源码构建

需要 Node.js 20 和 Python 3.12（用来压缩模型，需安装 `onnx`、`numpy`）。

```bash
npm install
npm run models    # 下载模型、Real-ESRGAN 和 VTracer 到 resources/（约 1.2 GB）
python scripts/shrink-models.py resources/models resources/models birefnet-general-lite.onnx isnet-general-use.onnx u2net-human-seg.onnx lama.onnx face-restore-gfpgan.onnx sam2/vision_encoder.onnx sam2/prompt_encoder_mask_decoder.onnx
npm run dev       # 开发模式
npm run dist      # 生成 Windows 安装包和 dist/TuDao 绿色版目录
npm run dist:mac  # 打包 Mac dmg（需在 Mac 上运行）
```

压缩模型这一步把大模型的权重存成半精度，体积减半（约 620 MB），LaMa 加载从约 10 秒降到约 2 秒；计算仍是全精度，画面差别小于一级灰度。可以用 `node scripts/compare-models.mjs <原版目录> resources/models <照片>` 核对压缩前后的差别。

推送 `v*` 标签（如 `v1.0.1`）时，GitHub Actions 会自动构建 Windows 和 Mac 包并创建草稿 Release，见 [.github/workflows/build.yml](.github/workflows/build.yml)。发版前先改 `package.json` 里的版本号。

### 测试

```bash
npm run e2e -- <图片> <输出目录>    # 端到端测试，逐个工具操作并截图
```

其他测试脚本在 `scripts/e2e-*.cjs`（证件照、马赛克、修复、高清、低配模式等）。设置 `PF_EXE` 指向打包好的 `TuDao.exe` 可测试打包版本；设置 `TUDAO_TIER=low` 或 `TUDAO_TIER=unsupported` 可模拟低配电脑。测试的设置和缓存放在系统临时目录，不会写进安装目录。

## 技术构成

- **界面**：Electron、React、TypeScript（electron-vite），重的图片运算放在 Web Worker 里，界面不卡顿
- **推理**：onnxruntime-node，Windows 用 DirectML，Mac 用 Core ML，在独立进程里运行
- **图片处理**：sharp（libvips）
- **放大**：Real-ESRGAN ncnn-vulkan
- **矢量化**：[VTracer](https://github.com/visioncortex/vtracer)（MIT）

### 使用的模型

| 用途 | 模型 | 许可证 |
|---|---|---|
| 抠图（精细） | [BiRefNet](https://github.com/ZhengPeng7/BiRefNet) general lite | MIT |
| 抠图（快速） | [DIS / ISNet](https://github.com/xuebinqin/DIS) general-use | Apache-2.0 |
| 抠图（人像） | [U²-Net](https://github.com/xuebinqin/U-2-Net) human seg | Apache-2.0 |
| 点选修正 | [SAM 2.1](https://github.com/facebookresearch/sam2) hiera tiny | Apache-2.0 |
| 消除、去水印 | [LaMa](https://github.com/advimman/lama) | Apache-2.0 |
| 人脸检测 | [YuNet](https://github.com/opencv/opencv_zoo)（OpenCV） | MIT |
| 划痕检测 | [Bringing Old Photos Back to Life](https://github.com/microsoft/Bringing-Old-Photos-Back-to-Life)（[ONNX 版](https://huggingface.co/Saimon8420/old-photo-scratch-detection-web)） | MIT |
| 人脸修复 | [GFPGAN](https://github.com/TencentARC/GFPGAN) 1.4 | Apache-2.0，含[另行授权的组件](licenses/GFPGAN.txt) |
| 文字检测 | [PP-OCRv4](https://github.com/PaddlePaddle/PaddleOCR) det（RapidOCR 版） | Apache-2.0 |
| 放大 | [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) | BSD-3-Clause |

抠图模型的 ONNX 版本来自 [rembg](https://github.com/danielgatis/rembg)。感谢以上项目的作者。

## 问题反馈

欢迎通过 [GitHub Issues](https://github.com/NodeGIS/tudao/issues) 反馈问题或提出建议。如有图片权属或肖像权方面的疑问，请注明图片所在位置，我们会核实并视情况更换或移除。请勿在公开讨论中提交身份证明、个人联系方式或本机路径。

## 许可证

© 2026 NodeGIS。图刀的原创代码和文档采用 [MIT-FC 1.0](LICENSE)（`LicenseRef-MIT-FC-1.0`）。该协议排除了 Anthropic 及第 2 条定义的其他主体，属于**源码可用**许可，未获 OSI 开源认证。

符合条件的用户可以使用、修改、商用和再分发。分发副本或实质性部分时请附上完整的 [LICENSE](LICENSE)，再许可和衍生作品也须遵守第 2 条。具体授权以英文原文为准。

第三方模型、工具、依赖和字体各有适用条款，详见[第三方声明](THIRD_PARTY_NOTICES.md)。提交代码前请阅读[贡献指南](CONTRIBUTING.md)。
