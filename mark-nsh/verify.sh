#!/bin/bash
# [INPUT]: 依赖 NSH 0.10.1、Rust（os/ 的 mark-os）、Node（sources.mjs）、替身系统层 os.mock.ts。
# [OUTPUT]: 重生成自标注的源码位置表，核对视觉值只来自设计变量，类型检查（含 cargo check）、无头测试（含 Rust 单测），
#           clippy 与 Windows 交叉检查，macOS 上再跑真实窗口的拖动测量与截图。
# [POS]: Mark 回归入口。界面测试全部跑在替身上，不碰真实系统。
# [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
set -eu
cd "$(dirname "$0")"
node sources.mjs
node ../probes/mark-tokens.mjs
nsh check .
nsh test .
(cd os && cargo clippy --all-targets -- -D warnings && cargo clippy --all-targets --target x86_64-pc-windows-msvc -- -D warnings)
if [ "$(uname)" = "Darwin" ]; then
  nsh test drag.test.tsx --target macos --filter 真实窗口
  nsh test shots.test.tsx --target macos
  for f in shots/*.png; do sips -Z 1600 "$f" >/dev/null; done
fi
