/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身系统层：屏幕正中是「立即购买」120×32，屏幕倍数 2；截屏、写图、复制、另存为记入 Storage "mock.journal"；
 *           导出换成只有 PNG 头的替身 fakePng，宽高是选区的像素；preview.saveAs 是「用户」在另存为窗口里选的路径）。
 * [OUTPUT]: 验证截图：⌥W 与把手按钮都能开，悬停吸附控件并露像素尺寸，单击选它、拖动框一块；方向键挪选区（⇧ 十倍）；
 *           矩形、箭头、编号、文字各画一笔，⌘Z 撤销、⇧⌘Z 重做；复制（回车）、存进当前组（⌘S）、另存为（取消留在截图里，选好才写）、钉在屏上；
 *           钉图先拿着键盘（⌘C 复制、Esc 关），右键菜单是 Mark 自己画的（复制、关掉）；截图层上右键直接钉（没选也没吸附时不动）；颜色不自动换、换色换粗细改刚画的那一笔（别的工具画的不动，一步撤销）；Esc 先放弃打的字，再放弃截图；没授权时不截、指去系统设置；
 *           工具条三区、条上只有颜色小点；二级菜单点 ⌄ 开收、换菜单、Esc 先收菜单、点画面收起照常画；各工具记各自的样式（下次截图还在）与最近颜色，导出带上（Storage "mock.render"）；
 *           新样式都画得出、都进导出；工具键 R A P T N M E 与打字时让键、提示写键；橡皮擦点哪擦哪、拖过去一串只算一步；截图并钉住选好就钉；
 *           批注这张图（按钮与 ⌘↩）：输入框锚在选区下方、带截下的图，不写字记作「见图」，位置与标识照单击选中的控件，图存成 shots/001-crop.png，
 *           记下后截图收起、角标出现；输入框里 Esc 不留空条；写了字照写；
 *           手感：选区外拖与单击把选区往那边拉大（画过的留着）、选区里双击复制（拿着工具不算、隔久了不算）、下方批注一行写了字回车直接记成一条（不开输入框）、不写回车复制、Esc 先清它；
 *           打字框跟着字变宽变高、点写好的字接着改（Esc 原样、改了原地换）、写完换带底跟着换；双向箭头去掉了，手写箭头记下整串点；
 *           自选颜色：「自选」开取色器（从现在的颜色开始），认不得的值标红不收，回车用上并记进最近用过、存进 Storage "mark.snip.colors"（重开还在，坏值丢掉），导出是这个色，Esc 先收取色器再收菜单。
 * [POS]: 截图与钉图的端到端回归。钉图的缩放、透明度与拖动的算术在 pin.test.ts；真窗口里的截图、复制与钉图在 probes 的验收跑。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";
import { INK } from "./design";
import { DEFAULT_STYLES } from "./snip";
import { imageName, imageURL } from "./imagePath";

test("截图路径保留盘符、空格、井号与字面百分号，提示只显示文件名", () => {
  expect(imageURL("C:\\My Images\\#1%20.png")).toBe("file:///C:/My%20Images/%231%2520.png");
  expect(imageURL("/tmp/a #.png")).toBe("file:///tmp/a%20%23.png");
  expect(imageName("C:\\图像\\截图.png")).toBe("截图.png");
});

const SURFACE = "snip-surface";
const BUY = { x: 900, y: 524, w: 120, h: 32 }; // 「立即购买」，全局 pt（屏幕原点 0,0）

async function mark(storage: Record<string, string> = {}) {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.seed": "none", ...storage } });
  await app.waitFor("handle");
  return app;
}
const journal = (app: App) => JSON.parse(app.storage()["mock.journal"] ?? "[]") as { op: string; args: any }[];
const ops = (app: App, op: string) => journal(app).filter((j) => j.op === op).map((j) => j.args);
const tap = (app: App, x: number, y: number) => app.touch([{ id: 1, actions: [{ type: "down", target: SURFACE, position: { x, y } }, { type: "up" }] }]);
const sweep = (app: App, from: { x: number; y: number }, to: { x: number; y: number }) =>
  app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: SURFACE, position: from },
        { type: "move", position: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 } },
        { type: "move", position: to },
        { type: "up" },
      ],
    },
  ]);
const sel = (app: App) => {
  const l = app.layout("snip-sel")!;
  return { x: l.x, y: l.y, w: l.width, h: l.height };
};
const ink = (app: App) => app.accessibility("snip-ink")?.name ?? "";
// ⌥W 开截图，等截下的画面到
async function snip(app: App) {
  await app.keyboard.press("alt+w");
  await app.waitFor(SURFACE);
  await app.waitUntil(() => ops(app, "snapScreen").length === 1);
  await app.waitFor("snip-frozen");
}
// 第二次截图（截屏记录已有一次）
async function snip2(app: App, shortcut = "alt+w") {
  await app.wait(300); // 快捷键 220ms 内的重复只算一次
  await app.keyboard.press(shortcut);
  await app.waitFor(SURFACE);
  await app.waitUntil(() => ops(app, "snapScreen").length === 2);
}
// 框一块（屏幕坐标）
async function frame(app: App, r: { x: number; y: number; w: number; h: number }) {
  await sweep(app, { x: r.x, y: r.y }, { x: r.x + r.w, y: r.y + r.h });
  await app.waitFor("snip-bar");
}

test("Windows 吸附框和遮罩直接使用同一选区，不拉伸 1pt 边线", async () => {
  const app = await open("./Preview.tsx", { platform: "windows", storage: { "preview.seed": "none" } });
  await app.waitFor("handle");
  await app.keyboard.press("ctrl+alt+a");
  await app.waitFor("snip-frozen");
  await app.hover(SURFACE);
  await app.waitFor("snip-hover");
  expect(app.layout("snip-hover")).toMatchObject({ x: BUY.x, y: BUY.y, width: BUY.w, height: BUY.h });
  expect(app.layout("snip-dim-left")).toMatchObject({ width: BUY.x, height: BUY.h });
  expect(app.layout("snip-dim-bottom")!.y).toBe(BUY.y + BUY.h);
});

test("Windows 截图与拾取切换：选区上下微调，Ctrl+C 复制，Ctrl+Shift+S 另存为", async () => {
  const path = "C:\\图像\\截图 1.png";
  const app = await open("./Preview.tsx", { platform: "windows", storage: { "preview.seed": "none", "preview.saveAs": path } });
  await app.waitFor("handle");
  await app.keyboard.press("ctrl+alt+m");
  await app.waitFor("surface-0000000000000001");
  await app.keyboard.press("ctrl+alt+a");
  await app.waitFor("snip-frozen");
  const r = { x: 200, y: 300, w: 320, h: 120 };
  await frame(app, r);
  await app.keyboard.press("up");
  expect(sel(app).y).toBe(299);
  await app.keyboard.press("shift+down");
  expect(sel(app).y).toBe(309);
  await app.keyboard.press("ctrl+c");
  await app.waitUntil(() => ops(app, "copyPng").length === 1);
  await snip2(app, "ctrl+alt+a");
  await app.waitFor("snip-frozen");
  await frame(app, r);
  await app.keyboard.press("ctrl+shift+s");
  await app.waitUntil(() => ops(app, "writePng").length === 2);
  expect(ops(app, "writePng")[1].dest).toBe(path);
  await app.waitFor("text:已另存为 截图 1.png");
  expect(app.shows(SURFACE)).toBe(false);
});

test("⌥W 开截图：悬停吸附控件露像素尺寸，单击选它、压暗让出选区；工具条出现；Esc 放弃", async () => {
  const app = await mark();
  await snip(app);
  expect(app.shows("snip-hint")).toBe(true);
  await app.hover(SURFACE); // 正中：「立即购买」
  await app.waitFor("snip-hover");
  // 框按弹簧滑动（原生动画值），位置写在它的无障碍名里
  expect(app.accessibility("snip-hover")?.name).toBe(`吸附 ${BUY.x},${BUY.y} ${BUY.w}×${BUY.h}`);
  expect(app.texts()).toContain("240 × 64"); // 120×32 pt，2 倍屏
  await tap(app, 960, 540);
  await app.waitFor("snip-bar");
  expect(sel(app)).toEqual(BUY);
  // 压暗让出选区：上方一条到选区顶，左边一条到选区左边
  expect(app.layout("snip-dim-top")!.height).toBe(BUY.y);
  expect(app.layout("snip-dim-left")!.width).toBe(BUY.x);
  expect(app.shows("snip-dim")).toBe(false);
  expect(app.shows("snip-hint")).toBe(false);
  expect(app.shows("snip-hover")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows(SURFACE));
  expect(ops(app, "writePng")).toEqual([]);
});

test("把手上的截图按钮也能开；拖动框一块，方向键挪 1pt、⇧ 挪 10pt，不出屏", async () => {
  const app = await mark();
  await app.hover("handle");
  await app.waitFor("snip");
  await app.press("snip");
  await app.waitFor(SURFACE);
  await frame(app, { x: 100, y: 200, w: 300, h: 150 });
  expect(sel(app)).toEqual({ x: 100, y: 200, w: 300, h: 150 });
  expect(app.texts()).toContain("600 × 300");
  await app.keyboard.press("right");
  await app.keyboard.press("down");
  expect(sel(app)).toEqual({ x: 101, y: 201, w: 300, h: 150 });
  await app.keyboard.press("shift+left");
  await app.keyboard.press("shift+up");
  expect(sel(app)).toEqual({ x: 91, y: 191, w: 300, h: 150 });
  for (let i = 0; i < 12; i++) await app.keyboard.press("shift+left");
  expect(sel(app).x).toBe(0);
  // 拖选区里面：整块挪
  await sweep(app, { x: 150, y: 250 }, { x: 250, y: 300 });
  await app.waitFor("snip-bar");
  expect(sel(app)).toEqual({ x: 100, y: 241, w: 300, h: 150 });
});

test("标注：矩形、箭头、编号、文字各一笔；⌘Z 撤销、⇧⌘Z 重做；画在选区外的不算", async () => {
  const app = await mark();
  await snip(app);
  await frame(app, { x: 200, y: 200, w: 600, h: 400 });
  await app.press("snip-shape");
  await sweep(app, { x: 250, y: 250 }, { x: 400, y: 350 });
  await app.press("snip-arrow");
  await sweep(app, { x: 500, y: 500 }, { x: 420, y: 360 });
  await app.press("snip-number");
  await tap(app, 600, 300);
  await tap(app, 650, 300);
  expect(ink(app)).toBe("rect arrow number:1 number:2");
  // 选区外拖：不画，选区往那边长（抓住右下角跟着拖），画过的都留着
  await app.press("snip-shape");
  await sweep(app, { x: 900, y: 700 }, { x: 1000, y: 800 });
  expect(ink(app)).toBe("rect arrow number:1 number:2");
  expect(sel(app)).toEqual({ x: 200, y: 200, w: 800, h: 600 });
  // 选区外单击：那一边长到点下处
  await tap(app, 150, 400);
  expect(sel(app)).toEqual({ x: 150, y: 200, w: 850, h: 600 });
  await tap(app, 500, 120);
  expect(sel(app)).toEqual({ x: 150, y: 120, w: 850, h: 680 });
  // 文字：点下处出输入框，回车收下
  await app.press("snip-text");
  await tap(app, 300, 500);
  await app.waitFor("snip-typing");
  await app.type("snip-typing", "这里太挤");
  await app.submit("snip-typing");
  await app.waitUntil(() => !app.shows("snip-typing"));
  expect(ink(app)).toBe("rect arrow number:1 number:2 text:这里太挤");
  // 撤销两笔，重做一笔
  await app.keyboard.press("mod+z");
  await app.keyboard.press("mod+z");
  expect(ink(app)).toBe("rect arrow number:1");
  await app.keyboard.press("shift+mod+z");
  expect(ink(app)).toBe("rect arrow number:1 number:2");
  // 撤销按钮同样；新画一笔后不能再重做
  await app.press("snip-undo");
  expect(app.enabled("snip-redo")).toBe(true);
  await app.press("snip-shape");
  await sweep(app, { x: 220, y: 220 }, { x: 260, y: 260 });
  expect(app.enabled("snip-redo")).toBe(false);
  expect(ink(app)).toBe("rect arrow number:1 rect");
  // 打字时 Esc 只放弃这段字，再按一次才放弃截图
  await app.press("snip-text");
  await tap(app, 300, 400);
  await app.waitFor("snip-typing");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("snip-typing"));
  expect(app.shows(SURFACE)).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows(SURFACE));
});

test("复制（回车）：按原分辨率写图并放进剪贴板，截图层收起", async () => {
  const app = await mark();
  await snip(app);
  await frame(app, { x: 100, y: 100, w: 200, h: 100 });
  await app.press("snip-shape");
  await sweep(app, { x: 120, y: 120 }, { x: 200, y: 160 });
  await app.keyboard.press("enter");
  await app.waitUntil(() => ops(app, "copyPng").length === 1);
  const [written] = ops(app, "writePng");
  expect(written.pixels).toEqual({ w: 400, h: 200 });
  expect(written.dest).toBe("/tmp/mark-mock/snip/screen-1-out.png");
  expect(ops(app, "copyPng")).toEqual([written.dest]);
  await app.waitFor("text:已复制截图");
  expect(app.shows(SURFACE)).toBe(false);
});

test("存进当前组（⌘S）：成为一条图片批注，图在组的 shots/ 里", async () => {
  const app = await mark();
  await snip(app);
  await frame(app, { x: 100, y: 100, w: 200, h: 100 });
  await app.keyboard.press("mod+s");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("截图已存进「")));
  const [written] = ops(app, "writePng");
  expect(written.dest).toMatch(/\/shots\/001-paste\.png$/);
  expect(written.pixels).toEqual({ w: 400, h: 200 });
  const item = ops(app, "saveItem").find((s) => s.kind === "image");
  expect(item).toBeTruthy();
  expect(app.texts().some((t) => /^截图已存进「.+」第 1 条$/.test(t))).toBe(true);
});

test("另存为：取消就留在截图里接着改；选好路径才写", async () => {
  const cancel = await mark();
  await snip(cancel);
  await frame(cancel, { x: 100, y: 100, w: 200, h: 100 });
  await cancel.press("snip-saveAs");
  await cancel.waitUntil(() => ops(cancel, "saveAs").length === 1);
  expect(ops(cancel, "saveAs")[0]).toMatch(/^截图 \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2}\.png$/);
  expect(cancel.shows("snip-bar")).toBe(true);
  expect(ops(cancel, "writePng")).toEqual([]);

  const app = await mark({ "preview.saveAs": "/tmp/mark-mock/out/截图.png" });
  await snip(app);
  await frame(app, { x: 100, y: 100, w: 200, h: 100 });
  await app.keyboard.press("shift+mod+s");
  await app.waitUntil(() => ops(app, "writePng").length === 1);
  expect(ops(app, "writePng")[0].dest).toBe("/tmp/mark-mock/out/截图.png");
  await app.waitFor("text:已另存为 截图.png");
  expect(app.shows(SURFACE)).toBe(false);
});

test("钉在屏上：1:1 钉在选区处，先拿着键盘（⌘C 复制、Esc 关）；右键是 Mark 自己的菜单", async () => {
  const app = await mark();
  await snip(app);
  await frame(app, { x: 300, y: 200, w: 240, h: 120 });
  await app.press("snip-pin");
  await app.waitFor("pin-1-0");
  expect(app.shows(SURFACE)).toBe(false);
  expect(ops(app, "writePng")[0]).toEqual({ dest: "/tmp/mark-mock/snip/pin-1.png", pixels: { w: 480, h: 240 } });
  const pin = app.window("pin-1-0").state()!.bounds;
  expect(pin).toEqual({ origin: { x: 300, y: 200 }, size: { width: 240, height: 120 } });
  expect(app.accessibility("pin-1-0")!.name).toBe("钉图 100% 透明度 100%");
  // 右键：没有系统菜单，开的是 Mark 画的那块
  await app.rightClick("pin-1-0");
  await app.waitFor("pin-menu");
  expect(app.menu()).toBe(null);
  for (const id of ["copy", "save", "saveAs", "reset", "close"]) expect(app.shows("pin-menu-" + id)).toBe(true);
  await app.press("pin-menu-copy");
  await app.waitUntil(() => ops(app, "copyPng").length === 1);
  expect(ops(app, "copyPng")[0]).toBe("/tmp/mark-mock/snip/pin-1.png");
  expect(app.shows("pin-menu")).toBe(false);
  await app.rightClick("pin-1-0");
  await app.waitFor("pin-menu");
  await app.press("pin-menu-close");
  await app.waitUntil(() => !app.shows("pin-1-0"));
  expect(app.windowIds()).not.toContain("pin-1-0");
  // 再钉一张：钉完就拿着键盘，⌘C 复制，Esc 关
  await snip2(app);
  await frame(app, { x: 600, y: 300, w: 100, h: 100 });
  await app.press("snip-pin");
  await app.waitFor("pin-2-0");
  await app.waitUntil(() => app.window("pin-2-0").state()?.focused === true);
  await app.keyboard.press("mod+c");
  await app.waitUntil(() => ops(app, "copyPng").length === 2);
  expect(ops(app, "copyPng")[1]).toBe("/tmp/mark-mock/snip/pin-2.png");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("pin-2-0"));
});

test("没有屏幕录制授权：不截屏，说一句并打开系统设置", async () => {
  const app = await mark({ "preview.permissions": JSON.stringify({ screen: false }) });
  await app.keyboard.press("alt+w");
  await app.waitFor("text:截图要先开「屏幕录制」授权");
  expect(app.shows(SURFACE)).toBe(false);
  expect(ops(app, "snapScreen")).toEqual([]);
  expect(ops(app, "openPermissionSettings")).toEqual(["screen"]);
});

// ============================================================================
//  工具条：三区、二级菜单、各工具记各自的样式、键盘、橡皮擦、新样式与导出
// ============================================================================
const TIP = 400; // duration-tooltip
const rendered = (app: App) => JSON.parse(app.storage()["mock.render"] ?? "[]") as { tool: string; kind: string; color: string; size: number; fill: boolean; text?: string; n?: number; points: { x: number; y: number }[] }[];
const xOf = (app: App, id: string) => app.layout(id)!.x;
async function ready(app: App) {
  await snip(app);
  await frame(app, { x: 200, y: 200, w: 600, h: 400 });
}

test("工具条分三区：画（六个工具各带 ⌄）| 改 | 出；条上没有色块，只在拿着的工具上露一个颜色小点", async () => {
  const app = await mark();
  await ready(app);
  const order = ["snip-shape", "snip-shape-more", "snip-arrow", "snip-pen", "snip-text", "snip-number", "snip-mosaic", "snip-mosaic-more", "snip-eraser", "snip-undo", "snip-redo", "snip-cancel", "snip-pin", "snip-saveAs", "snip-save", "snip-mark", "snip-copy"];
  for (let i = 1; i < order.length; i++) expect(xOf(app, order[i]!)).toBeGreaterThan(xOf(app, order[i - 1]!));
  // 区与区之间比区里的按钮隔得开
  const inZone = xOf(app, "snip-undo") - xOf(app, "snip-eraser");
  expect(xOf(app, "snip-eraser") - xOf(app, "snip-mosaic-more")).toBeGreaterThan(inZone);
  expect(xOf(app, "snip-cancel") - xOf(app, "snip-redo")).toBeGreaterThan(inZone);
  // 都在条里
  const bar = app.layout("snip-bar")!;
  expect(xOf(app, "snip-copy") + 28).toBeLessThanOrEqual(bar.x + bar.width);
  expect(app.shows("snip-color-0")).toBe(false);
  expect(app.shows("snip-size-0")).toBe(false);
  expect(app.shows("snip-shape-dot")).toBe(false);
  await app.press("snip-arrow");
  expect(app.shows("snip-arrow-dot")).toBe(true);
  expect(app.shows("snip-shape-dot")).toBe(false);
});

test("二级菜单：点 ⌄ 开并拿起这个工具，再点收起；换一个 ⌄ 换菜单；Esc 先收菜单再放弃截图；点画面收起并照常画", async () => {
  const app = await mark();
  await ready(app);
  await app.press("snip-shape-more");
  await app.waitFor("snip-menu");
  expect(app.accessibility("snip-menu")?.name).toBe("形状的样式");
  expect(app.shows("snip-shape-dot")).toBe(true);
  for (const id of ["snip-kind-rect", "snip-kind-round", "snip-kind-ellipse", "snip-kind-line", "snip-fill", "snip-size-3", "snip-color-0", "snip-color-11"]) expect(app.shows(id)).toBe(true);
  expect(app.shows("snip-recent-0")).toBe(false);
  // 菜单浮在工具条下方（选区在上），左边对着形状
  expect(app.layout("snip-menu")!.y).toBeGreaterThan(app.layout("snip-bar")!.y);
  await app.press("snip-shape-more");
  await app.waitUntil(() => !app.shows("snip-menu"));
  // 换一个：箭头的菜单是箭头的样式
  await app.press("snip-shape-more");
  await app.waitFor("snip-menu");
  await app.press("snip-arrow-more");
  await app.waitUntil(() => app.accessibility("snip-menu")?.name === "箭头的样式");
  for (const id of ["snip-kind-single", "snip-kind-curve", "snip-kind-taper"]) expect(app.shows(id)).toBe(true);
  expect(app.shows("snip-kind-double")).toBe(false); // 双向箭头去掉了
  expect(app.shows("snip-fill")).toBe(false);
  // 打码：马赛克有格子大小、没有颜色；模糊连格子也没有
  await app.press("snip-mosaic-more");
  await app.waitUntil(() => app.accessibility("snip-menu")?.name === "打码的样式");
  expect(app.shows("snip-size-0")).toBe(true);
  expect(app.shows("snip-color-0")).toBe(false);
  await app.press("snip-kind-blur");
  await app.waitUntil(() => !app.shows("snip-size-0"));
  // Esc：先收菜单，截图还在
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("snip-menu"));
  expect(app.shows(SURFACE)).toBe(true);
  // 点画面：菜单收起，这一下照常画
  await app.press("snip-shape-more");
  await app.waitFor("snip-menu");
  await sweep(app, { x: 250, y: 250 }, { x: 400, y: 350 });
  expect(app.shows("snip-menu")).toBe(false);
  expect(ink(app)).toBe("rect");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows(SURFACE));
});

test("各工具记各自的样式：形状换实心椭圆、第 7 色、特粗，箭头不受影响；导出带上；下次截图还记得；最近用过的颜色", async () => {
  const app = await mark();
  await ready(app);
  await app.press("snip-shape-more");
  await app.waitFor("snip-menu");
  await app.press("snip-kind-ellipse");
  await app.press("snip-fill");
  await app.press("snip-color-6");
  await app.press("snip-size-3");
  expect(app.accessibility("snip-kind-ellipse")?.checked).toBe("true");
  expect(app.accessibility("snip-fill")?.checked).toBe("true");
  await sweep(app, { x: 250, y: 250 }, { x: 400, y: 350 });
  await app.press("snip-arrow");
  await sweep(app, { x: 500, y: 500 }, { x: 420, y: 360 });
  expect(ink(app)).toBe("ellipse+fill arrow");
  // 最近用过：箭头的菜单里有刚才那一色
  await app.press("snip-arrow-more");
  await app.waitFor("snip-menu");
  expect(app.shows("snip-recent-0")).toBe(true);
  expect(app.accessibility("snip-kind-single")?.checked).toBe("true");
  await app.keyboard.press("escape");
  await app.keyboard.press("enter");
  await app.waitUntil(() => ops(app, "copyPng").length === 1);
  const [ellipse, arrow] = rendered(app);
  expect(ellipse).toMatchObject({ tool: "shape", kind: "ellipse", fill: true, size: 3 });
  expect(arrow).toMatchObject({ tool: "arrow", kind: "single", size: 1, fill: false });
  expect(ellipse!.color).not.toBe(arrow!.color);
  // 下次截图：形状还是实心椭圆
  await snip2(app);
  await frame(app, { x: 200, y: 200, w: 600, h: 400 });
  await app.press("snip-shape");
  await sweep(app, { x: 250, y: 250 }, { x: 400, y: 350 });
  expect(ink(app)).toBe("ellipse+fill");
});

test("新样式都画得出、都进导出：圆角、直线、手写与渐粗箭头、荧光笔、带底文字、空心与字母编号、模糊", async () => {
  const app = await mark();
  await ready(app);
  const pick = async (tool: string, kind: string) => {
    await app.press(`snip-${tool}-more`);
    await app.waitFor("snip-menu");
    await app.press(`snip-kind-${kind}`);
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("snip-menu"));
  };
  let y = 230;
  const line = async () => {
    await sweep(app, { x: 230, y }, { x: 330, y: y + 30 });
    y += 40;
  };
  // 同一个工具连着换样式会改刚画的那一笔，这里换着工具画
  await pick("shape", "round");
  await line();
  await pick("arrow", "curve");
  await line();
  await pick("shape", "line");
  await line();
  await pick("arrow", "taper");
  await line();
  await pick("pen", "marker");
  await line();
  await pick("mosaic", "blur");
  await line();
  await pick("number", "ring");
  await tap(app, 600, 300);
  await pick("text", "label");
  await tap(app, 600, 400);
  await app.waitFor("snip-typing");
  await app.type("snip-typing", "看这里");
  await app.submit("snip-typing");
  await app.waitUntil(() => !app.shows("snip-typing"));
  await pick("number", "letter");
  await tap(app, 650, 300);
  await tap(app, 700, 300);
  const want = "round arrow-curve line arrow-taper marker blur number:1 label:看这里 number:A number:B";
  expect(ink(app)).toBe(want);
  await app.press("snip-copy");
  await app.waitUntil(() => ops(app, "copyPng").length === 1);
  const out = rendered(app);
  expect(out.map((s) => s.kind)).toEqual(["round", "curve", "line", "taper", "marker", "blur", "ring", "label", "letter", "letter"]);
  // 手写箭头记下的是拖过的整串点，直的只记起止
  expect(out[1]!.points.length).toBe(3);
  expect(out[3]!.points.length).toBe(2);
});

test("键盘拿工具：R A P T N M E 各拿一个，再按放下；打字时字母归输入框", async () => {
  const app = await mark();
  await ready(app);
  const keys: [string, string][] = [["r", "shape"], ["a", "arrow"], ["p", "pen"], ["t", "text"], ["n", "number"]];
  for (const [k, t] of keys) {
    await app.keyboard.press(k);
    expect(app.shows(`snip-${t}-dot`)).toBe(true);
  }
  await app.keyboard.press("m");
  expect(app.accessibility("snip-mosaic")?.name).toBe("打码");
  await app.keyboard.press("e");
  await app.keyboard.press("e");
  await app.keyboard.press("r");
  expect(app.shows("snip-shape-dot")).toBe(true);
  await app.keyboard.press("r");
  expect(app.shows("snip-shape-dot")).toBe(false);
  // 打字时：按 R 不换工具
  await app.keyboard.press("t");
  await tap(app, 300, 500);
  await app.waitFor("snip-typing");
  await app.keyboard.press("r");
  expect(app.shows("snip-typing")).toBe(true);
  expect(app.shows("snip-shape-dot")).toBe(false);
  // 提示写名字与键
  await app.keyboard.press("escape");
  await app.hover("snip-arrow");
  await app.wait(TIP * 1.5);
  await app.waitFor("snip-tip");
  expect(app.texts()).toContain("箭头");
  expect(app.texts()).toContain("A");
});

test("橡皮擦：点中哪一笔擦哪一笔，点空白不擦；拖过去擦一串只算一步，⌘Z 都回来", async () => {
  const app = await mark();
  await ready(app);
  await app.press("snip-shape");
  await sweep(app, { x: 250, y: 250 }, { x: 400, y: 350 });
  await app.press("snip-arrow");
  await sweep(app, { x: 500, y: 500 }, { x: 420, y: 360 });
  await app.press("snip-number");
  await tap(app, 700, 300);
  expect(ink(app)).toBe("rect arrow number:1");
  await app.press("snip-eraser");
  await tap(app, 700, 560); // 空白
  expect(ink(app)).toBe("rect arrow number:1");
  await tap(app, 704, 303); // 编号上
  expect(ink(app)).toBe("rect arrow");
  await app.keyboard.press("mod+z");
  expect(ink(app)).toBe("rect arrow number:1");
  // 一笔拖过矩形与箭头：两笔都擦掉，只算一步
  await sweep(app, { x: 260, y: 260 }, { x: 460, y: 430 });
  expect(ink(app)).toBe("number:1");
  await app.keyboard.press("mod+z");
  expect(ink(app)).toBe("rect arrow number:1");
  await app.keyboard.press("shift+mod+z");
  expect(ink(app)).toBe("number:1");
});

test("截图并钉住（⌥⇧W）：选好一块就钉在屏上，不出工具条", async () => {
  const app = await mark();
  await app.keyboard.press("alt+shift+w");
  await app.waitFor(SURFACE);
  await app.waitUntil(() => ops(app, "snapScreen").length === 1);
  await sweep(app, { x: 300, y: 200 }, { x: 540, y: 320 });
  await app.waitFor("pin-1-0");
  expect(app.shows(SURFACE)).toBe(false);
  expect(ops(app, "writePng")[0]).toEqual({ dest: "/tmp/mark-mock/snip/pin-1.png", pixels: { w: 480, h: 240 } });
});

// ============================================================================
//  批注这张图：截下的图（带画的）成为当前组里的一条区域批注，接着开输入框
// ============================================================================
type Saved = { kind: string; say: string; target?: { app?: { name: string }; chain: unknown[] }; area?: unknown; shots: string[] };
const saves = (app: App) => ops(app, "saveItem") as Saved[];
// 选中「立即购买」，在上面画一个框
async function buyWithBox(app: App) {
  await snip(app);
  await app.hover(SURFACE);
  await app.waitFor("snip-hover");
  await tap(app, 960, 540);
  await app.waitFor("snip-bar");
  await app.press("snip-shape");
  await sweep(app, { x: 930, y: 534 }, { x: 990, y: 546 });
}

test("批注这张图：点「批注」开输入框，锚在选区下方、带截下的图；不写字回车也记下（见图），位置与标识照选中的控件；截图收起、拾取退出、角标出现", async () => {
  const app = await mark();
  await buyWithBox(app);
  expect(app.shows("count")).toBe(false);
  await app.press("snip-mark");
  await app.waitFor("composer");
  expect(app.shows(SURFACE)).toBe(false);
  expect(app.shows("composer-picture")).toBe(true);
  expect(app.shows("readText")).toBe(false);
  // 锚在选区（「立即购买」）下方
  const c = app.layout("composer")!;
  expect(c.y).toBeGreaterThanOrEqual(BUY.y + BUY.h);
  expect(c.x).toBeLessThanOrEqual(BUY.x + BUY.w);
  // 截下的图先写进暂存目录给人看，还没记下
  expect(ops(app, "writePng").map((w) => w.dest)).toEqual(["/tmp/mark-mock/snip/screen-1-mark.png"]);
  expect(saves(app)).toEqual([]);
  await app.keyboard.press("enter");
  await app.waitUntil(() => saves(app).length > 0 && ops(app, "writePng").length === 2);
  const item = saves(app)[0]!;
  expect(item.kind).toBe("area");
  expect(item.say).toBe("见图");
  expect(item.area).toEqual(BUY);
  expect(item.target?.app?.name).toBeTruthy();
  expect(item.target?.chain.length).toBeGreaterThan(0);
  const kept = ops(app, "writePng")[1]!;
  expect(kept.dest).toMatch(/\/shots\/001-crop\.png$/);
  expect(kept.pixels).toEqual({ w: 240, h: 64 });
  await app.waitUntil(() => saves(app).at(-1)!.shots.includes("shots/001-crop.png"));
  // 导出的就是画了框的那张
  expect(rendered(app).map((s) => s.kind)).toEqual(["rect"]);
  await app.waitUntil(() => !app.shows("composer"));
  await app.waitFor("count");
  expect(app.texts()).toContain("1");
});

test("批注这张图：写了字照写；⌘↩ 也行，键在设置里能改、提示里写着；输入框里 Esc 放弃，不留空条", async () => {
  const app = await mark();
  await buyWithBox(app);
  await app.hover("snip-mark");
  await app.wait(TIP * 1.5);
  await app.waitFor("snip-tip");
  expect(app.texts()).toContain("⌘↩");
  await app.keyboard.press("mod+enter");
  await app.waitFor("composer");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("composer"));
  expect(saves(app)).toEqual([]);
  expect(app.shows("count")).toBe(false);
  // 再来一次，写一句
  await snip2(app);
  await frame(app, { x: 300, y: 300, w: 200, h: 100 });
  await app.press("snip-mark");
  await app.waitFor("composer");
  await app.type("note", "这块颜色太淡");
  await app.keyboard.press("enter");
  await app.waitUntil(() => saves(app).length > 0);
  expect(saves(app)[0]!.say).toBe("这块颜色太淡");
  expect(saves(app)[0]!.area).toEqual({ x: 300, y: 300, w: 200, h: 100 });
});

test("自选颜色：菜单里的「自选」开取色器，从现在的颜色开始；认不得的值标红不收；回车用上、记进最近用过、存下来；导出就是这个色；Esc 一层层退", async () => {
  const app = await mark();
  await ready(app);
  await app.press("snip-shape-more");
  await app.waitFor("snip-menu");
  expect(app.shows("snip-custom")).toBe(true);
  expect(app.shows("snip-picker")).toBe(false);
  await app.press("snip-custom");
  await app.waitFor("snip-picker");
  for (const id of ["snip-sv", "snip-hue", "snip-picked", "snip-hex"]) expect(app.shows(id)).toBe(true);
  expect(app.accessibility("snip-custom")?.checked).toBe("true");
  // 从这个工具现在的颜色开始
  expect(app.accessibility("snip-picked")?.name).toBe(DEFAULT_STYLES.shape.color);
  // 认不得：标红，取色器不收
  await app.type("snip-hex", "zz");
  await app.submit("snip-hex");
  await app.waitUntil(() => (app.accessibility("snip-hex")?.name ?? "").includes("认不得"));
  expect(app.shows("snip-picker")).toBe(true);
  // 认得：用上并收起，记进最近用过
  await app.clear("snip-hex");
  await app.type("snip-hex", "#3A7BD5");
  await app.submit("snip-hex");
  await app.waitUntil(() => !app.shows("snip-picker"));
  expect(app.shows("snip-menu")).toBe(true);
  expect(app.accessibility("snip-recent-0")?.checked).toBe("true");
  await app.waitUntil(() => (app.storage()["mark.snip.colors"] ?? "").includes("#3a7bd5"));
  // Esc 一层层退：取色器 → 菜单 → 截图
  await app.press("snip-custom");
  await app.waitFor("snip-picker");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("snip-picker"));
  expect(app.shows("snip-menu")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("snip-menu"));
  expect(app.shows(SURFACE)).toBe(true);
  // 导出就是这个色
  await sweep(app, { x: 250, y: 250 }, { x: 400, y: 350 });
  await app.keyboard.press("enter");
  await app.waitUntil(() => ops(app, "copyPng").length === 1);
  expect(rendered(app)[0]).toMatchObject({ tool: "shape", color: "#3a7bd5" });
});

test("自选颜色存下来：重开 Mark 后最近用过里还有", async () => {
  const app = await mark({ "mark.snip.colors": JSON.stringify({ recent: ["#3a7bd5", "nope", "#ABC"] }) });
  await ready(app);
  await app.press("snip-pen-more");
  await app.waitFor("snip-menu");
  await app.waitFor("snip-recent-1");
  expect(app.accessibility("snip-recent-0")?.name).toBe("最近 1");
  expect(app.shows("snip-recent-2")).toBe(false); // 坏值丢掉，三位的展开
});

test("右键直接钉：选好后在截图层上右键，钉在选区处；什么都没选也没吸附到时右键不动", async () => {
  const app = await mark();
  await snip(app);
  await app.rightClick(SURFACE);
  await app.wait(200);
  expect(app.shows(SURFACE)).toBe(true);
  expect(ops(app, "writePng").length).toBe(0);
  await frame(app, { x: 300, y: 200, w: 240, h: 120 });
  await app.rightClick(SURFACE);
  await app.waitFor("pin-1-0");
  expect(app.shows(SURFACE)).toBe(false);
  expect(app.window("pin-1-0").state()!.bounds).toEqual({ origin: { x: 300, y: 200 }, size: { width: 240, height: 120 } });
  expect(app.menu()).toBe(null);
});

test("颜色不自动换；换颜色、粗细改的是刚画的那一笔与之后的笔，别的工具画的不动，一步撤销", async () => {
  const app = await mark();
  await ready(app);
  await app.press("snip-shape");
  await sweep(app, { x: 250, y: 250 }, { x: 330, y: 300 });
  await sweep(app, { x: 350, y: 250 }, { x: 430, y: 300 });
  // 不满意第二个框：换色、换粗细，它跟着变，第一个不动
  await app.press("snip-shape-more");
  await app.waitFor("snip-menu");
  await app.press("snip-color-9");
  await app.press("snip-size-3");
  await app.press("snip-size-2");
  await app.keyboard.press("escape");
  await app.keyboard.press("mod+z"); // 撤销一步：只退回最后那次换粗细
  await sweep(app, { x: 450, y: 250 }, { x: 530, y: 300 }); // 之后的框用新颜色
  // 箭头换色：最后一笔是框，框不动
  await app.press("snip-arrow-more");
  await app.waitFor("snip-menu");
  await app.press("snip-color-6");
  await app.keyboard.press("escape");
  await sweep(app, { x: 600, y: 500 }, { x: 520, y: 360 });
  await app.keyboard.press("enter");
  await app.waitUntil(() => ops(app, "copyPng").length === 1);
  const got = rendered(app).map((s) => [s.tool, s.color, s.size]);
  expect(got).toEqual([
    ["shape", INK.colors[0], 1],
    ["shape", INK.colors[9], 3],
    ["shape", INK.colors[9], 2],
    ["arrow", INK.colors[6], 1],
  ]);
});


// ============================================================================
//  手感：框外点一下把选区拉大、选区上双击复制、截图下方的批注一行、打字框跟着字长、改写好的字、换样式改刚写的字
// ============================================================================
test("选区里没拿工具连点两下：复制并收起；拿着工具点两下照常画", async () => {
  const app = await mark();
  await ready(app);
  await app.press("snip-number");
  await tap(app, 300, 300);
  await tap(app, 300, 300);
  expect(ink(app)).toBe("number:1 number:2");
  expect(ops(app, "copyPng")).toEqual([]);
  await app.press("snip-number"); // 放下工具
  await tap(app, 500, 400);
  await tap(app, 500, 400);
  await app.waitUntil(() => ops(app, "copyPng").length === 1);
  await app.waitUntil(() => !app.shows(SURFACE));
  // 隔得久的两下不算双击
  await snip2(app);
  await frame(app, { x: 100, y: 100, w: 200, h: 100 });
  await tap(app, 150, 150);
  await app.wait(600);
  await tap(app, 150, 150);
  expect(app.shows(SURFACE)).toBe(true);
});

test("截图下方一行批注：写一句回车，带着画好的图直接记成一条（不再开输入框）；不写字回车照旧复制；Esc 先清掉写的", async () => {
  const app = await mark();
  await buyWithBox(app);
  expect(app.shows("snip-note")).toBe(true);
  // 批注一行在工具条里、选区下方
  expect(app.layout("snip-note")!.y).toBeGreaterThan(app.layout("snip-copy")!.y);
  await app.type("snip-note", "按钮太挤");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.value("snip-note") === "");
  expect(app.shows(SURFACE)).toBe(true);
  await app.type("snip-note", "按钮太挤");
  await app.submit("snip-note");
  await app.waitUntil(() => saves(app).length > 0);
  const item = saves(app)[0]!;
  expect(item.kind).toBe("area");
  expect(item.say).toBe("按钮太挤");
  expect(item.area).toEqual(BUY);
  expect(app.shows("composer")).toBe(false);
  await app.waitUntil(() => saves(app).at(-1)!.shots.includes("shots/001-crop.png"));
  expect(rendered(app).map((s) => s.kind)).toEqual(["rect"]);
  // 再截一次，不写字回车：复制
  await snip2(app);
  await frame(app, { x: 100, y: 100, w: 200, h: 100 });
  await app.submit("snip-note");
  await app.waitUntil(() => ops(app, "copyPng").length === 1);
});

test("截图上打字：框跟着字变宽、⇧回车换行变高；拿着文字工具点写好的字就接着改，Esc 原样留着；换成带底，刚写的那段跟着换", async () => {
  const app = await mark();
  await ready(app);
  await app.press("snip-text");
  await tap(app, 250, 300);
  await app.waitFor("snip-typing");
  const narrow = app.layout("snip-typing")!;
  await app.type("snip-typing", "这一行字写得很长很长很长很长很长很长");
  await app.waitUntil(() => app.layout("snip-typing")!.width > narrow.width);
  const wide = app.layout("snip-typing")!;
  await app.keyboard.press("shift+enter");
  await app.type("snip-typing", "第二行");
  await app.waitUntil(() => app.layout("snip-typing")!.height > wide.height);
  await app.submit("snip-typing");
  await app.waitUntil(() => !app.shows("snip-typing"));
  expect(ink(app)).toBe("text:这一行字写得很长很长很长很长很长很长\n第二行");
  // 点写好的字：输入框带着原来的字出来，Esc 不动它
  await tap(app, 260, 305);
  await app.waitFor("snip-typing");
  expect(app.value("snip-typing")).toBe("这一行字写得很长很长很长很长很长很长\n第二行");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("snip-typing"));
  expect(ink(app)).toBe("text:这一行字写得很长很长很长很长很长很长\n第二行");
  // 再点它改掉，原地换（不多一段）
  await tap(app, 260, 305);
  await app.waitFor("snip-typing");
  await app.clear("snip-typing");
  await app.type("snip-typing", "改短了");
  await app.submit("snip-typing");
  await app.waitUntil(() => !app.shows("snip-typing"));
  expect(ink(app)).toBe("text:改短了");
  // 写完不满意：换成带底，刚写的这段跟着换（一步撤销）
  await app.press("snip-text-more");
  await app.waitFor("snip-menu");
  await app.press("snip-kind-label");
  await app.keyboard.press("escape");
  expect(ink(app)).toBe("label:改短了");
  await app.keyboard.press("mod+z");
  expect(ink(app)).toBe("text:改短了");
});
