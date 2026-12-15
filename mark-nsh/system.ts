/**
 * [INPUT]: 依赖 os.ts 的 MarkOS / MarkOSAsync 接口。不认识任何实现。
 * [OUTPUT]: 提供 os()（同步：权限、指针、项目文件夹与换根目录、按住说话的键与听到的字）、osAsync()（后台：悬停、截图、冻结截图、框内元素、识字、读剪贴板图片、拿键盘、开始与停止听写、拍改后图、选文件夹、更新前核对签名、截图的取屏、落盘、复制与另存为）、
 *           install（启动前装上实现）与 asyncOf（把同步实现包成 Promise，替身用；只有后台版本的几项 Later 替身可选）。
 * [POS]: 界面与系统层之间唯一的接缝。App.tsx 装 os.native.ts 的真实实现，Preview.tsx 装 os.mock.ts 的替身。
 *        界面只写 os().xxx / osAsync().xxx；耗时操作一律走 osAsync，界面线程不等系统层。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import type { Element, Heard, Keep, Kept, MarkOS, MarkOSAsync, Overview, Point, Rect, Reshoot, Shot, Snap, TextRead } from "./os";

let impl: { sync: MarkOS; async: MarkOSAsync } | null = null;

const missing = () => Error("系统层未安装：入口要先调用 install()");
export const os = (): MarkOS => (impl ?? raise()).sync;
export const osAsync = (): MarkOSAsync => (impl ?? raise()).async;
function raise(): never {
  throw missing();
}

// 只有后台版本的那几项，替身给同步版本（真实实现要在主线程或后台线程上做）
export type Later = {
  takeKeyboard(frame: Rect): boolean;
  freeze(at: Point, opts?: { includeSelf?: boolean }): number;
  keepFrozen(id: number, spec: Keep): Kept;
  renderOverview(spec: Overview): Shot;
  elementsIn(rect: Rect): Element[];
  textLayout(rect: Rect): TextRead;
  listen(langs: string[]): string;
  stopListening(): Heard;
  reshoot(spec: Reshoot): Shot | null;
  chooseFolder(start?: string): string | null;
  updateSigner(appId: string): string | null;
  snapScreen(at: Point, dir: string): Snap;
  writePng(bytes: Uint8Array, dest: string): Shot;
  copyPng(path: string): void;
  saveAs(name: string): string | null;
};
// 同步实现的 Promise 版本：替身没有后台线程，结果放到下一个微任务里交回，时序与真实实现一致
export function asyncOf(sync: MarkOS & Partial<Later>): MarkOSAsync {
  const missing = (name: string) => () => Promise.reject(Error(name + " 只有真实系统层有"));
  const later = <T>(work: () => T) => Promise.resolve().then(work);
  return {
    hitTest: (p) => later(() => sync.hitTest(p)),
    selectedText: () => later(() => sync.selectedText()),
    capture: (rect, dest, opts) => later(() => sync.capture(rect, dest, opts)),
    readText: (rect) => later(() => sync.readText(rect)),
    clipboardImage: (dest) => later(() => sync.clipboardImage(dest)),
    takeKeyboard: (frame) => later(() => sync.takeKeyboard?.(frame) ?? false),
    freeze: sync.freeze ? (at, opts) => later(() => sync.freeze!(at, opts)) : missing("freeze"),
    keepFrozen: sync.keepFrozen ? (id, spec) => later(() => sync.keepFrozen!(id, spec)) : missing("keepFrozen"),
    renderOverview: sync.renderOverview ? (spec) => later(() => sync.renderOverview!(spec)) : missing("renderOverview"),
    elementsIn: (rect) => later(() => sync.elementsIn?.(rect) ?? []),
    textLayout: sync.textLayout ? (rect) => later(() => sync.textLayout!(rect)) : missing("textLayout"),
    listen: sync.listen ? (langs) => later(() => sync.listen!(langs)) : missing("listen"),
    stopListening: sync.stopListening ? () => later(() => sync.stopListening!()) : missing("stopListening"),
    reshoot: sync.reshoot ? (spec) => later(() => sync.reshoot!(spec)) : missing("reshoot"),
    chooseFolder: (start) => later(() => sync.chooseFolder?.(start) ?? null),
    updateSigner: (appId) => later(() => sync.updateSigner?.(appId) ?? null),
    snapScreen: sync.snapScreen ? (at, dir) => later(() => sync.snapScreen!(at, dir)) : missing("snapScreen"),
    writePng: sync.writePng ? (bytes, dest) => later(() => sync.writePng!(bytes, dest)) : missing("writePng"),
    copyPng: sync.copyPng ? (path) => later(() => sync.copyPng!(path)) : missing("copyPng"),
    saveAs: (name) => later(() => sync.saveAs?.(name) ?? null),
  };
}

// 只在界面启动前调用一次：App.tsx 与 Preview.tsx
export function install(sync: MarkOS, async: MarkOSAsync = asyncOf(sync)) {
  impl = { sync, async };
}
