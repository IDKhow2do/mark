/**
 * [INPUT]: 依赖 os.native.ts 的真实系统层（Rust crate os/）、system 的 install、Mark.tsx 的 launch。
 * [OUTPUT]: Mark 的正式入口（nsh run / nsh package 的入口文件）。
 * [POS]: 只做两件事：装上真实系统层，启动。预览与测试走 Preview.tsx 的替身。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { launch } from "./Mark";
import { os, osAsync } from "./os.native";
import { install } from "./system";

install(os, osAsync);
launch();
