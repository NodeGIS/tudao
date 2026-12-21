# 图刀第三方声明 · TuDao third-party notices

[MIT-FC 1.0](LICENSE) 适用于图刀原创部分。下列第三方作品保留各自的版权和许可，图刀的授权不改变其使用或再分发条件。下表列出上游项目的许可和实际下载来源。使用特定转换版权重时，还需核对该文件的授权。

MIT-FC 1.0 covers TuDao’s original work. Third-party works retain their own copyrights and terms. The table identifies upstream licenses and the sources of the downloads. Check the terms for the specific converted weights before redistributing them or using them commercially.

## 模型和工具 · Models and tools

| 组件 / Component | 分发来源 / Download source | 上游许可 / Upstream terms |
| --- | --- | --- |
| BiRefNet general lite | [rembg](https://github.com/danielgatis/rembg/releases/tag/v0.0.0) | [MIT](licenses/BiRefNet.txt) |
| DIS / ISNet general-use, U²-Net human segmentation | [rembg](https://github.com/danielgatis/rembg/releases/tag/v0.0.0) | [Apache-2.0](licenses/Apache-2.0.txt) |
| SAM 2.1 hiera tiny | [onnx-community](https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX) | [Apache-2.0](licenses/Apache-2.0.txt) |
| LaMa © 2021 Samsung Research | [Carve](https://huggingface.co/Carve/LaMa-ONNX) | [Apache-2.0](licenses/Apache-2.0.txt) |
| PP-OCRv4 detection © 2016 PaddlePaddle Authors | [RapidOCR](https://huggingface.co/SWHL/RapidOCR) | [Apache-2.0](licenses/Apache-2.0.txt) |
| YuNet | [OpenCV](https://huggingface.co/opencv/face_detection_yunet) | [MIT](licenses/YuNet.txt) |
| Bringing Old Photos Back to Life | [Saimon8420](https://huggingface.co/Saimon8420/old-photo-scratch-detection-web/tree/fdaf4799eaeb7f0ad50ea9e88ac86505486ce3be) | [MIT](licenses/Scratch-Detection.txt) |
| GFPGAN 1.4 | [FaceFusion models-3.0.0](https://github.com/facefusion/facefusion-assets/releases/tag/models-3.0.0) | [Apache-2.0 and component terms](licenses/GFPGAN.txt) |
| Real-ESRGAN and ncnn-vulkan | [v0.2.5.0](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0) | [BSD-3-Clause](licenses/Real-ESRGAN.txt), [MIT](licenses/Real-ESRGAN-ncnn-vulkan.txt), [ncnn](licenses/ncnn.txt) |
| VTracer | [0.6.4](https://github.com/visioncortex/vtracer/releases/tag/0.6.4) | [MIT](licenses/VTracer.txt) |

抠图模型由 [rembg](licenses/rembg.txt) 提供 ONNX 文件。图刀的发布流程使用 `scripts/shrink-models.py` 处理 BiRefNet、ISNet、U²-Net、LaMa、GFPGAN 和 SAM 2.1，在适用时固定批次大小为 1，将部分权重转为半精度并在计算前转回单精度。

The release build modifies the ONNX files for BiRefNet, ISNet, U²-Net, LaMa, GFPGAN and SAM 2.1. Where applicable, it fixes the batch size at one and stores selected weights as float16 with casts back to float32 for inference.

**GFPGAN** 的[上游声明](https://github.com/TencentARC/GFPGAN/blob/master/LICENSE)列出了单独许可的第三方组件，包括 NVIDIA 对 StyleGAN2 相关代码的非商业使用限制。再分发或商用前，请核实这些条款对所用 ONNX 文件的适用范围。

The GFPGAN notice lists separate terms for third-party components, including NVIDIA’s non-commercial terms for StyleGAN2 code. Verify how they apply to the particular ONNX export before redistribution or commercial use.

## 应用依赖 · Application dependencies

Windows 发行包的声明位于 `resources/`，macOS 位于 `TuDao.app/Contents/Resources/`。解压或重新打包时请保留这些文件。

Keep the notices in `resources/` on Windows or `TuDao.app/Contents/Resources/` on macOS when repackaging.

- Electron, React, React DOM, Scheduler, Zustand (MIT), Lucide (ISC and Feather attribution), Barlow and Barlow Semi Condensed (SIL OFL 1.1), sharp (Apache-2.0) and other installed runtime dependencies are listed in the packaged `licenses/npm.txt`.
- Chromium notices are in `LICENSES.chromium.html` next to the Windows executable or in the macOS `licenses/` directory.
- [ONNX Runtime 1.20.1](https://github.com/microsoft/onnxruntime/tree/v1.20.1) — [MIT](licenses/ONNX-Runtime.txt) and [third-party notices](licenses/ONNX-Runtime-ThirdPartyNotices.txt).
- [libvips](https://github.com/libvips/libvips/tree/v8.15.3) and related native libraries are loaded dynamically by sharp. See the [LGPLv3 and GPLv3 texts](licenses/LGPL-3.0.txt), [sharp-libvips build sources](https://github.com/lovell/sharp-libvips/tree/v8.15.3) and the platform-specific library list in `licenses/npm.txt`.
- Windows builds include [Microsoft DirectML](https://www.nuget.org/packages/Microsoft.AI.DirectML/1.15.2) and the [Visual C++ OpenMP runtime](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files). Microsoft’s distribution terms apply.

## 示例图片 · Example images

项目文档使用 AI 生成的虚构人物演示图片处理功能。示例不代表任何个人或机构为图刀背书。

The documentation uses an AI-generated fictional portrait to demonstrate image editing. No endorsement by any person or organization is implied.
