# Mark

Point at any app's UI, say what should change, and hand the batch to a coding agent.

在任何软件上指着界面说一句话，Mark 把它整理成一个文件夹，交给 Claude Code、Codex 等编码 Agent。

- Hover highlights the real control (accessibility tree), click to pick it, drag to box an area, ⌥/Alt-click for a point, toggle 文字 to select text.
- Each note opens right where you picked; Enter saves. The screen is frozen at the moment you pick.
- A batch is a plain folder (`~/Mark/<group>/`): `mark.md` for people and agents, `items/NNN.json`, and `shots/` with a numbered overview per window and small crops.
- 交出去 copies a short prompt for your agent; Mark can also annotate its own UI with component + `file:line`.

Platforms: macOS 14+ (daily use) and Windows 11 (in testing).

## Download

[Releases](../../releases): **nightly** is rebuilt on every push to `main`; tagged versions are stable.

- **Windows:** download `Mark-windows-x64.zip`, unzip, run `Mark.exe` (SmartScreen: More info → Run anyway).
- **macOS:** `Mark-macos-unsigned.zip` is unsigned (right-click → Open the first time). Build locally (below) for a signed app that keeps its permissions across updates.

## Build from source

Requirements: [NSH 0.9.0](https://nsh.dev), Rust (stable), Node 22.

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
