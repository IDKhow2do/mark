# Mark

Point at any app's UI, say what should change, and hand the batch to a coding agent.

在任何软件上指着界面说一句话，Mark 把它整理成一个文件夹，交给 Claude Code、Codex 等编码 Agent。

- Hover highlights the real control (accessibility tree), click to pick it, drag to box an area, ⌥/Alt-click for a point, toggle 文字 to select text.
- Each note opens right where you picked; Enter saves. The screen is frozen at the moment you pick.
- A batch is a plain folder (`~/Mark/<group>/`): `mark.md` for people and agents, `items/NNN.json`, and `shots/` with a numbered overview per window and small crops.
- 交出去 copies a one-line pointer to the folder for your agent; Mark can also annotate its own UI with component + `file:line`.
- Screenshots like PixPin: ⌥W (Windows Ctrl+Alt+A), draw shapes, arrows, text, numbers, mosaic in any color, then copy, save, pin on screen, or turn it straight into an annotation.

Platforms: macOS 14+ (daily use) and Windows 11 (in testing).

## Download

[Releases](../../releases): tagged versions (`v0.4.002` …) are stable; **nightly** is rebuilt on every push to `main`.

- **Windows 11:** download `Mark-windows-x64.zip`, unzip, run `Mark.exe`. SmartScreen may warn the first time: More info → Run anyway. No extra permission needed.
- **macOS 14+:** download `Mark-macos-unsigned.zip`, unzip, move `Mark.app` to Applications. It is not notarized, so the first launch is blocked: open System Settings → Privacy & Security and click **Open Anyway** (or run `xattr -dr com.apple.quarantine /Applications/Mark.app`). Then grant Accessibility and Screen Recording when Mark asks. Each new download of an unsigned build may ask for those two permissions again; build locally (below) for a signed app that keeps them.

下载：Windows 解压后运行 `Mark.exe`；macOS 第一次打开会被拦，到「系统设置 → 隐私与安全性」点「仍要打开」，再按提示开「辅助功能」和「屏幕录制」。快捷键：⌥⌘M（Windows Ctrl+Alt+M）开始标注，⌥⌘C（Windows Ctrl+Alt+C）交出去复制，⌥W（Windows Ctrl+Alt+A）截图，⌘,（Windows Ctrl+,）设置。

## Build from source

Requirements: [NSH 0.10.1](https://nsh.dev), Rust (stable), Node 22.

```sh
# macOS / Linux
curl -fsSL https://nsh.dev/install.sh | sh
# Windows (PowerShell)
irm https://nsh.dev/install.ps1 | iex
```

```sh
cd mark-nsh
nsh run .                  # run with hot reload
nsh check . && nsh test .  # type check + headless tests (mock system layer)
nsh package . --target windows   # Windows: dist folder + zip
./package.sh               # macOS: signed Mark.app (needs an Apple Development identity)
```

macOS needs Accessibility and Screen Recording permission. Windows needs no extra permission.

More detail (Chinese): [mark-nsh/README.md](mark-nsh/README.md).

## License

MIT
