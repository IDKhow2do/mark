/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身系统层：拿键盘、冻结截图记入 mock.journal）。
 * [OUTPUT]: 验证拾取时键盘归拾取层而不激活 Mark：开始即请系统层把拾取层定为键盘窗口，输入框出现时再要一次；
 *           输入框能打字、Esc 能退出，从不切换前台应用；没开辅助功能时手势提示上多一条提醒，点它去设置，这个版本第一次启动也替用户打开一次；
 *           按住 ⌥ 时指针处出点与坐标、提示里 ⌥ 一项亮起。
 * [POS]: 真机反馈「点了输入不了、Esc 没反应、只能选整个窗口、点和元素分不清」的回归。真实的键盘归属只在真机上看得到，
 *        见 proof/（夹具应用上的真机验收）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const SURFACE = "surface-0000000000000001";
const journal = (app: App) => JSON.parse(app.storage()["mock.journal"] ?? "[]") as { op: string; args: any }[];
const keyboards = (app: App) => journal(app).filter((j) => j.op === "takeKeyboard");
async function mark(storage: Record<string, string> = {}) {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.seed": "none", ...storage } });
  await app.waitFor("handle");
  return app;
}
const tap = (app: App, x: number, y: number) =>
  app.touch([{ id: 1, actions: [{ type: "down", target: SURFACE, position: { x, y } }, { type: "up" }] }]);

test("开始拾取：拾取层拿键盘、不激活 Mark；输入框出现时再要一次，能打字、Esc 能退出", async () => {
  const app = await mark();
  expect(keyboards(app)).toEqual([]);
  await app.press("pick");
  await app.waitUntil(() => keyboards(app).length >= 1);
  expect(keyboards(app)[0]!.args).toEqual({ x: 0, y: 0, w: 1920, h: 1080 }); // 拾取层所在那块屏
  const before = keyboards(app).length;
  await tap(app, 960, 540);
  await app.waitFor("composer");
  await app.waitUntil(() => keyboards(app).length > before);
  await app.type("note", "能打字");
  await app.submit("note");
  await app.waitFor("pin-1");
  await tap(app, 1300, 400);
  await app.waitFor("composer");
  await app.keyboard.press("escape"); // 输入框开着时 Esc 也退出
  await app.waitFor(SURFACE, { state: "gone" });
  // 快捷键开始也一样
  await app.keyboard.press("mod+alt+m");
  await app.waitFor(SURFACE);
  await app.hover("handle");
  await app.press("pick");
  await app.waitFor(SURFACE, { state: "gone" });
  // 从不切换前台应用
  expect(journal(app).some((j) => j.op === "activate" || j.op === "activateApp")).toBe(false);
});

test("没开辅助功能：手势提示上多一条提醒，点它去设置；开着时没有", async () => {
  const off = await mark({ "preview.noAccess": "1" });
  await off.press("pick");
  await off.hover(SURFACE);
  await off.waitFor("access-notice");
  expect(off.texts()).toContain("没有辅助功能权限，只能选整个窗口");
  expect(off.texts()).toContain("去开启");
  await off.press("access-notice");
  expect(journal(off)).toContainEqual({ op: "openPermissionSettings", args: "accessibility" });
  expect(off.shows(SURFACE)).toBe(true); // 点提醒不退出拾取，也不算单击选元素
  expect(off.shows("composer")).toBe(false);
  const on = await mark();
  await on.press("pick");
  await on.hover(SURFACE);
  await on.waitFor("hint");
  expect(on.shows("access-notice")).toBe(false);
});

test("没开辅助功能：这个版本第一次启动就替用户打开授权那一页，再启动不再打扰；开着时不打开", async () => {
  const first = await mark({ "preview.noAccess": "1" });
  await first.waitUntil(() => journal(first).some((j) => j.op === "openPermissionSettings"));
  expect(journal(first).filter((j) => j.op === "openPermissionSettings")).toEqual([{ op: "openPermissionSettings", args: "accessibility" }]);
  const asked = first.storage()["mark.accessAsked"];
  expect(asked).toBeTruthy();
  const again = await mark({ "preview.noAccess": "1", "mark.accessAsked": asked! });
  await again.wait(300);
  expect(journal(again).some((j) => j.op === "openPermissionSettings")).toBe(false);
  const on = await mark();
  await on.wait(300);
  expect(journal(on).some((j) => j.op === "openPermissionSettings")).toBe(false);
});

test("按住 ⌥：指针处一个点写出会记下的坐标，提示里 ⌥ 一项亮起；松开即回到选元素", async () => {
  const app = await mark();
  await app.press("pick");
  await app.hover(SURFACE);
  await app.waitFor("chip");
  expect(app.shows("point-dot")).toBe(false);
  await app.keyboard.down("alt");
  await app.hover(SURFACE);
  await app.waitFor("point-dot");
  expect(app.shows("chip")).toBe(false); // 元素高亮让开
  expect(app.shows("hint-point-on")).toBe(true);
  // 写的就是单击后记下的那句：屏幕正中是示例窗口内 (540, 340)
  await app.waitFor("text:点 · 窗口内 (540, 340)");
  await tap(app, 960, 540);
  await app.keyboard.up("alt");
  await app.waitFor("composer");
  expect(app.texts()).toContain("点 · 窗口内 (540, 340)");
  await app.keyboard.press("escape");
  await app.press("pick");
  await app.hover(SURFACE);
  await app.waitFor("chip");
  expect(app.shows("point-dot")).toBe(false);
  expect(app.shows("hint-point-on")).toBe(false);
});
