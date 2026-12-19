# Mark · 给 AI 的屏幕批注

在任何软件上指着界面说一句话，Mark 把它整理成一个文件夹（说明、总图、局部图），交给 Claude Code、Codex 等编码 Agent。

技术栈：NSH 0.10.1（TSX 界面）+ Rust 系统层 mark-os（macOS：AX、ScreenCaptureKit、Vision；Windows：UIA、截图、OCR）。

- [mark-nsh/](mark-nsh/CLAUDE.md) 应用本体：界面、拾取、项目文件夹、系统层 crate os/、验收夹具 proof/。
- design/tokens.json 设计变量。Mark 的视觉值只从这里取（mark-nsh/design.tsx 是唯一入口）。
- probes/mark-tokens.mjs 检查 mark-nsh 里没有散写的颜色、阴影、弹簧与时长。
- probes/mark-package.mjs 发布前关卡：打好的包有图标、版本号是 semver、有给更新器的压缩包。
- .github/workflows/build.yml 在 Windows 与 macOS 上检查、测试、打包并过发布前关卡；推 main 更新 nightly，推 v* 标签发正式版并附更新清单 latest.json。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
