# 参与图刀开发 · Contributing to TuDao

欢迎通过 [Issues](https://github.com/NodeGIS/tudao/issues) 反馈问题或提议新功能。请说明系统版本、图刀版本、复现步骤和预期结果。涉及证件或人像时，请用虚构数据或有权公开的样图复现，遮盖文件路径、姓名和联系方式。

涉及安全漏洞或隐私泄露时，请勿在公开 Issue 中披露敏感信息。如果仓库已启用私密报告，请使用 GitHub「Security」页面中的「Report a vulnerability」。

1. 按 [README 的构建说明](README.md#从源码构建) 安装依赖。仅修改文档或做类型检查时无需下载模型。
2. 提交代码前运行 `npm run typecheck` 和 `npm run build`。修改图片处理功能时，请在 PR 中说明测试图片类型、操作步骤和结果。
3. 请确认有权按 [MIT-FC 1.0](LICENSE) 提交原创贡献。引入第三方内容时保留原许可，注明来源并更新[第三方声明](THIRD_PARTY_NOTICES.md)。请勿提交模型权重、构建产物或签名密钥。

## English

For [issues](https://github.com/NodeGIS/tudao/issues), include your OS, TuDao version, steps to reproduce and expected result. Use synthetic examples or images cleared for publication. Redact personal details and local paths.

Keep sensitive security and privacy details out of public issues. If private reporting is enabled, use “Report a vulnerability” on the repository’s Security tab.

1. Follow the [build instructions](README.en.md#building-from-source). Documentation edits and type checks do not require models.
2. Run `npm run typecheck` and `npm run build` for code changes. For image processing changes, describe the test inputs, steps and results in the pull request.
3. Submit original contributions you have the right to license under [MIT-FC 1.0](LICENSE). Preserve third-party licenses, credit sources and update the [notices](THIRD_PARTY_NOTICES.md). Leave weights, build outputs and signing keys out of Git.
