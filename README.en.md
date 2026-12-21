<div align="center">

<img src="resources/icon.png" width="96" alt="TuDao icon">

# TuDao 图刀

### 拿起“图刀”，立地成图

*Pick up TuDao, and the picture is done.*

**A local AI photo workbench: background removal, ID photos, watermark and object removal, old photo restoration and upscaling, all on your own computer.**

[简体中文](README.md) · English

![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20·%20macOS%2011%2B-2f2f33)
![Version](https://img.shields.io/badge/version-1.0.0-f5c400)
![Offline](https://img.shields.io/badge/photos-never%20uploaded-3a7d44)
[![License MIT-FC 1.0](https://img.shields.io/badge/license-MIT--FC%201.0-C05F3C)](LICENSE)

**[Windows installer](https://github.com/NodeGIS/tudao/releases/download/v1.0.0/TuDao-1.0.0-win-x64-setup.exe) · [Windows portable](https://github.com/NodeGIS/tudao/releases/download/v1.0.0/TuDao-1.0.0-win-x64.zip) · [Mac download](https://github.com/NodeGIS/tudao/releases/download/v1.0.0/TuDao-1.0.0-mac-arm64.dmg)**

<img src="docs/screenshots/cutout.jpg" alt="TuDao background removal" width="900">

</div>

> The interface is in Simplified Chinese.

## Why TuDao

- **Your photos stay on your computer.** Every AI model runs locally, with no account, no upload and no network needed. Good for IDs, contracts and family photos you would rather not hand to a website.
- **One app for everyday photo fixes.** Eleven tools share one canvas and one history, so every step can be undone, compared with the original, or returned to.
- **Ready to run.** Windows offers an installer and a portable edition. Every build includes the models for offline use.
- **Uses your graphics card.** DirectML on Windows (NVIDIA, AMD and Intel GPUs) and Core ML on Mac, falling back to the CPU when no GPU is available.

## Features

| Tool | What it does |
|---|---|
| Edit | Rotate, flip, straighten, crop to a ratio; brightness, contrast, saturation and temperature |
| Scan | Flatten photos of documents, receipts and book pages into clean scans; lay out ID card copies at true size on A4 |
| Cutout | Three models (fine, fast, portrait), with click or brush refinement; one-click product shot, blurred background and sticker |
| ID photo | Finds and levels the face, removes the background, changes the backdrop color; 8 standard sizes; print-ready 6-inch sheets |
| Watermark | Detects and removes text watermarks; adds text or logo watermarks, single or tiled |
| Mosaic | Pixelate or blur by selection, or all faces and text at once; AI restoration of mosaic areas |
| AI erase | Paint over people, objects or text and fill the area from its surroundings |
| Restore | Removes scratches and spots from old photos, restores faces, removes yellowing, optional upscale |
| Upscale | 2× / 4× for photos or anime art, with optional face enhancement |
| File size | Fits a file into a required size range while keeping its dimensions where possible |
| Vector | Turns logos, icons and line art into SVG vectors, in color or black and white, sharp at any size |

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/id-photo.jpg" alt="ID photo"><p align="center">ID photo: face detection, backdrop color, standard size</p></td>
    <td width="50%"><img src="docs/screenshots/id-sheet.jpg" alt="ID photo sheet"><p align="center">6-inch print sheet with cut lines</p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/blur-background.jpg" alt="Blurred background"><p align="center">One-click blurred background after a cutout</p></td>
    <td width="50%"><img src="docs/screenshots/restore.jpg" alt="Simulated photo damage and restoration"><p align="center">Simulated damage on the left, restored photo on the right</p></td>
  </tr>
</table>

The demo portrait was generated with AI without using a specific person as a reference. For the restoration example, a test script simulated scratches and fading. We marked the damaged areas with TuDao’s brush and ran the restoration tool.

## Download

Pick one file under **Assets** on the [latest release](https://github.com/NodeGIS/tudao/releases/latest). You can skip the automatically generated source code archives.

| Platform | File | How to start |
| --- | --- | --- |
| Windows 10 / 11 x64 installer | `*-win-x64-setup.exe` | Double-click to install, then open TuDao from the Start menu. |
| Windows 10 / 11 x64 portable | `*-win-x64.zip` | Extract to a writable folder and run `TuDao.exe`. Keep `portable.txt` next to it to store settings and cache in `data/`. |
| macOS 11 or later, Apple silicon | `*-mac-arm64.dmg` | Open the disk image and drag TuDao to Applications. |

The Windows installer is unsigned and the Mac app has not been notarized by Apple. Download from this repository and verify the SHA-256 digest on the release page. See [Apple’s security guidance](https://support.apple.com/en-us/102445) if macOS cannot verify the developer.

### System requirements

| Computer | Experience |
|---|---|
| 8 GB RAM or more, 4+ cores | Everything works normally |
| 4–8 GB RAM or 2–3 cores | Low-resource mode: pictures over 24 MP are scaled down on open, upscaling is capped at 36 MP, and cutout defaults to the fast model |
| Under 4 GB RAM or 1 core | A warning at start-up; you can still try it |

Any long task can be cancelled. If processing is interrupted (for example, out of memory), the app recovers on its own without a restart.

## Shortcuts

On Mac, use ⌘ in place of Ctrl.

| Shortcut | Action |
|---|---|
| Ctrl+O / Ctrl+S | Open / export |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo |
| Enter | Apply edits in the Edit tool |
| C | Compare with the original |
| [ / ] | Brush size |
| Space + drag, mouse wheel | Pan, zoom |
| Ctrl+0 / Ctrl+1 | Fit to window / 100% |

## Building from source

Requires Node.js 20 and Python 3.12 with `onnx` and `numpy` (to shrink the models).

```bash
npm install
npm run models    # download the models, Real-ESRGAN and VTracer into resources/ (about 1.2 GB)
python scripts/shrink-models.py resources/models resources/models birefnet-general-lite.onnx isnet-general-use.onnx u2net-human-seg.onnx lama.onnx face-restore-gfpgan.onnx sam2/vision_encoder.onnx sam2/prompt_encoder_mask_decoder.onnx
npm run dev       # development mode
npm run dist      # Windows installer and portable folder in dist/TuDao
npm run dist:mac  # Mac dmg (run on a Mac)
```

Shrinking stores the large models' weights as float16. That halves their size (to about 620 MB) and cuts LaMa's load time from about 10 s to 2 s. Computation stays in float32, and the output differs by less than one gray level. `node scripts/compare-models.mjs <original dir> resources/models <photo>` checks the difference.

Pushing a `v*` tag (such as `v1.0.1`) makes GitHub Actions build the Windows and Mac packages and create a draft release; see [.github/workflows/build.yml](.github/workflows/build.yml). Update the version in `package.json` first.

### Tests

```bash
npm run e2e -- <picture> <output dir>    # end-to-end test: runs each tool and saves screenshots
```

More test scripts are in `scripts/e2e-*.cjs` (ID photo, mosaic, restore, upscale, low-spec mode and more). Set `PF_EXE` to a packaged `TuDao.exe` to test the package. Set `TUDAO_TIER=low` or `TUDAO_TIER=unsupported` to simulate a weaker computer. Tests keep their settings and cache in the system temp folder.

## How it's built

- **App:** Electron, React, TypeScript (electron-vite). Heavy image work runs in a Web Worker, so the window stays responsive.
- **Inference:** onnxruntime-node in a separate process, with DirectML on Windows and Core ML on Mac.
- **Image processing:** sharp (libvips).
- **Upscaling:** Real-ESRGAN ncnn-vulkan.
- **Vectorizing:** [VTracer](https://github.com/visioncortex/vtracer) (MIT).

### Models

| Used for | Model | License |
|---|---|---|
| Cutout (fine) | [BiRefNet](https://github.com/ZhengPeng7/BiRefNet) general lite | MIT |
| Cutout (fast) | [DIS / ISNet](https://github.com/xuebinqin/DIS) general-use | Apache-2.0 |
| Cutout (portrait) | [U²-Net](https://github.com/xuebinqin/U-2-Net) human seg | Apache-2.0 |
| Click refinement | [SAM 2.1](https://github.com/facebookresearch/sam2) hiera tiny | Apache-2.0 |
| Erase, watermark removal | [LaMa](https://github.com/advimman/lama) | Apache-2.0 |
| Face detection | [YuNet](https://github.com/opencv/opencv_zoo) (OpenCV) | MIT |
| Scratch detection | [Bringing Old Photos Back to Life](https://github.com/microsoft/Bringing-Old-Photos-Back-to-Life) ([ONNX export](https://huggingface.co/Saimon8420/old-photo-scratch-detection-web)) | MIT |
| Face restoration | [GFPGAN](https://github.com/TencentARC/GFPGAN) 1.4 | Apache-2.0 with [separately licensed components](licenses/GFPGAN.txt) |
| Text detection | [PP-OCRv4](https://github.com/PaddlePaddle/PaddleOCR) det (RapidOCR build) | Apache-2.0 |
| Upscaling | [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) | BSD-3-Clause |

The ONNX cutout models come from [rembg](https://github.com/danielgatis/rembg). Thanks to the authors of all these projects.

## Feedback

Send bug reports and suggestions through [GitHub Issues](https://github.com/NodeGIS/tudao/issues). For image rights or likeness concerns, identify the image by its location. We will review it and replace or remove it as appropriate. Keep identity documents, contact details and local paths out of public discussions.

## License

© 2026 NodeGIS. TuDao’s original code and documentation are licensed under [MIT-FC 1.0](LICENSE) (`LicenseRef-MIT-FC-1.0`). It excludes Anthropic and the other parties defined in Section 2. This is a **source-available** license without OSI approval.

Eligible users may use, modify, sell and redistribute the work. Include the full [LICENSE](LICENSE) with copies or substantial portions and keep sublicenses and derivative works subject to Section 2. See the license for the full terms.

Third-party models, tools, dependencies and fonts retain their own terms. See [third-party notices](THIRD_PARTY_NOTICES.md) and the [contribution guide](CONTRIBUTING.md).
