/**
 * [INPUT]: 依赖 mark-os（Rust crate os/ 经 NSH 导出的 MarkOS 模块）与 os.ts 的接口类型。
 * [OUTPUT]: 提供 os（MarkOS 的真实实现）与 osAsync（MarkOSAsync，耗时操作的后台线程版本）。
 * [POS]: mark-nsh 的系统层绑定。界面运行时从这里取实现，测试改用 os.mock.ts。只做转接，不含逻辑。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { MarkOS as native } from "mark-os";
import type { Kept, MarkOS, MarkOSAsync } from "./os";

// NSH 生成的声明把 Rust 的 Option 字段写成 `x?: T | null`。Rust 端为 None 时整个字段缺席（skip_none），
// 从不给 null。NoNull 只在类型层去掉字段里的这层 null，编译器仍逐字段核对两边形状；顶层的 `| null`（如
// selectedText 没有选区）保留。
type NoNull<T> =
  T extends Promise<infer U>
    ? Promise<NoNull<U>>
    : T extends (infer U)[]
      ? NoNull<U>[]
      : T extends object
        ? { [K in keyof T]: NoNull<Exclude<T[K], null>> }
        : T;
type Typed<M> = { [K in keyof M]: M[K] extends (...args: infer A) => infer R ? (...args: A) => NoNull<R> : never };

const typed = native as unknown as Typed<typeof native>;

// 同步版本：名字与签名和 os.ts 的 MarkOS 一一对应，赋值即核对。
export const os: MarkOS = typed;

export const osAsync: MarkOSAsync = {
  hitTest: (p) => typed.hitTestAsync(p),
  selectedText: () => typed.selectedTextAsync(),
  capture: (rect, dest, opts) => typed.captureAsync(rect, dest, opts),
  readText: (rect) => typed.readTextAsync(rect),
  clipboardImage: (dest) => typed.clipboardImageAsync(dest),
  takeKeyboard: (frame) => typed.takeKeyboardAsync(frame),
  freeze: (at, opts) => typed.freezeAsync(at, opts),
  keepFrozen: (id, spec) => typed.keepFrozenAsync(id, spec) as Promise<Kept>, // scene 在系统层是字符串，取值见 os.ts 的 Kept
  renderOverview: (spec) => typed.renderOverviewAsync(spec),
  elementsIn: (rect) => typed.elementsInAsync(rect),
  textLayout: (rect) => typed.textLayoutAsync(rect),
  listen: (langs) => typed.listenAsync(langs),
  stopListening: () => typed.stopListeningAsync(),
  reshoot: (spec) => typed.reshootAsync(spec),
  chooseFolder: (start) => typed.chooseFolderAsync(start),
  updateSigner: (appId) => typed.updateSignerAsync(appId),
  snapScreen: (at, dir) => typed.snapScreenAsync(at, dir),
  writePng: (bytes, dest) => typed.writePngAsync(bytes, dest),
  copyPng: (path) => typed.copyPngAsync(path),
  saveAs: (name) => typed.saveAsAsync(name),
};
