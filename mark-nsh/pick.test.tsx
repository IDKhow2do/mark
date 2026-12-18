/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身系统层：屏幕正中是「立即购买」，链为 按钮 < 定价卡片 < 画布 < 窗口）。
 * [OUTPUT]: 验证悬停链变粗变细（小签上露「外一圈 › 这一圈 › 里一圈」后淡回名字；「↑ 选大一圈 · ↓ 选小一圈」只在第一次换之前出现，跨启动记得）、就地输入贴近点击处并夹在屏内、一套手势（单击选元素、拖动框区域、⌥ 单击记位置、
 *           文字开关开着时拖动框文字）、手势提示、确认写入项目并截图、选区直达、一次 Esc 的行为、
 *           输入框里粘贴图片即记下、撤销（把手按钮与 ⌘Z）只删这次刚记下的一条。
 * [POS]: 拾取流程的端到端回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const SURFACE = "surface-0000000000000001";
const STAGE = "stage-0000000000000001";
const LINE = { x: 660, y: 682 }; // 「只有在你需要的时候，它才会出现。」那一行

async function mark(storage: Record<string, string> = {}) {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.seed": "none", ...storage } });
  await app.waitFor("handle");
  return app;
}
const tap = (app: App, x: number, y: number) =>
  app.touch([{ id: 1, actions: [{ type: "down", target: SURFACE, position: { x, y } }, { type: "up" }] }]);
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
const box = (app: App, id: string) => app.layout(id)!;
const journal = (app: App) => JSON.parse(app.storage()["mock.journal"] ?? "[]") as { op: string; args: any }[];
// 空白开始时自动建的项目（批注 MM-DD）：从粘贴图片的路径里取项目文件夹
const pasted = (app: App) => journal(app).find((j) => j.op === "clipboardImage")?.args as string | undefined;
// 悬停把手展开，再按其中一个按钮
async function handle(app: App, button: string) {
  await app.hover("handle");
  await app.waitFor(button);
  await app.press(button);
}

test("按住说话：输入框顶上一行换成「正在听」与波形，没授权时写原因", async () => {
  const app = await mark({ "preview.talk": "listening" });
  await app.press("pick");
  await app.waitFor("text:按住 ⌃");
  await tap(app, 960, 540);
  await app.waitFor("listening");
  await app.waitFor("wave");
  await app.waitFor("text:正在听… 松开 ⌃ 结束");
  const denied = await mark({ "preview.talk": "error" });
  await denied.press("pick");
  await tap(denied, 960, 540);
  await denied.waitFor("talk-error");
  await denied.waitFor("text:没有麦克风授权：系统设置 › 隐私与安全性 › 麦克风");
});

test("悬停取最深元素，↑↓ 沿链变粗变细，小签上露层级后淡回名字，单击按所选粒度", async () => {
  const app = await mark();
  await app.press("pick");
  await app.hover(SURFACE);
  await app.waitFor("text:按钮 · 立即购买");
  expect(app.texts()).toContain("↑ 选大一圈 · ↓ 选小一圈"); // 第一次换粒度之前写明，小签上没有一排小格
  await app.keyboard.press("up");
  await app.waitFor("chip-crumb"); // 外一圈 › 这一圈 › 里一圈，只写角色名
  for (const role of ["滚动区", "分组", "按钮"]) expect(app.texts()).toContain(role);
  expect(app.texts()).not.toContain("分组 · 定价卡片");
  expect(app.texts()).toContain("↑↓"); // 换过一次，提示收成 ↑↓，记下不再出现
  expect(app.storage()["mark.tip.step"]).toBe("1");
  await app.waitFor("text:分组 · 定价卡片"); // M.crumb 后淡回名字
  expect(app.shows("chip-crumb")).toBe(false);
  for (const name of ["滚动区 · 画布", "窗口 · 示例 — 定价页"]) {
    await app.keyboard.press("up");
    await app.waitFor("text:" + name);
  }
  await app.keyboard.press("up"); // 到顶不再变
  await app.waitFor("text:窗口 · 示例 — 定价页");
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.waitFor("text:分组 · 定价卡片");
  await tap(app, 960, 540);
  await app.waitFor("composer");
  expect(app.texts()).toContain("分组 · 定价卡片");
  // 输入框在卡片正下方 10pt、左缘对齐卡片
  expect(box(app, "composer")).toMatchObject({ x: 800, y: 610 });
});

test("Windows 悬停使用完整矩形，切换粒度时四边与控件对齐", async () => {
  const app = await open("./Preview.tsx", { platform: "windows", storage: { "preview.seed": "none" } });
  await app.waitFor("handle");
  await app.press("pick");
  await app.hover(SURFACE);
  await app.waitFor("text:按钮 · 立即购买");
  expect(box(app, "live-frame")).toMatchObject({ x: 900, y: 524, width: 120, height: 32 });
  await app.keyboard.press("up");
  await app.waitFor("text:分组 · 定价卡片");
  expect(box(app, "live-frame")).toMatchObject({ x: 800, y: 430, width: 320, height: 170 });
  await app.keyboard.press("up");
  await app.waitFor("text:滚动区 · 画布");
  expect(box(app, "live-frame")).toMatchObject({ x: 640, y: 252, width: 860, height: 588 });
  await app.keyboard.press("down");
  await app.waitFor("text:分组 · 定价卡片");
  await app.keyboard.press("down");
  await app.waitFor("text:按钮 · 立即购买");
  expect(box(app, "live-frame")).toMatchObject({ x: 900, y: 524, width: 120, height: 32 });
});

test("Windows 选到分组再移到同组其他控件，不锁在分组", async () => {
  const app = await open("./Preview.tsx", { platform: "windows", storage: { "preview.seed": "none" } });
  await app.waitFor("handle");
  await app.press("pick");
  await app.hover(SURFACE);
  await app.waitFor("text:按钮 · 立即购买");
  await app.keyboard.press("up");
  await app.waitFor("text:分组 · 定价卡片");
  await tap(app, 900, 458);
  await app.waitFor("composer");
  expect(app.texts()).toContain("文字 · 专业版");
});

test("Windows 单击大容器时输入框留在手边，选中的元素不变", async () => {
  const app = await open("./Preview.tsx", { platform: "windows", storage: { "preview.seed": "none" } });
  await app.waitFor("handle");
  await app.press("pick");
  await tap(app, 1250, 370);
  await app.waitFor("composer");
  expect(app.texts()).toContain("滚动区 · 画布");
  expect(box(app, "composer")).toMatchObject({ x: 1250, y: 416 });
  await app.keyboard.press("escape");
  await app.press("pick");
  await tap(app, 960, 540);
  await app.waitFor("composer");
  expect(app.texts()).toContain("按钮 · 立即购买");
  expect(box(app, "composer")).toMatchObject({ x: 960, y: 566 });
});

test("「↑ 选大一圈 · ↓ 选小一圈」看过就不再出现（跨启动）", async () => {
  const app = await mark({ "mark.tip.step": "1" });
  await app.press("pick");
  await app.hover(SURFACE);
  await app.waitFor("text:按钮 · 立即购买");
  expect(app.texts()).toContain("↑↓");
  expect(app.texts()).not.toContain("↑ 选大一圈 · ↓ 选小一圈");
});

test("就地输入贴着框的下边，角落里夹回屏内", async () => {
  const app = await mark();
  await app.press("pick");
  await tap(app, 960, 540);
  await app.waitFor("composer");
  expect(box(app, "composer")).toMatchObject({ x: 900, y: 566 }); // 按钮下方
  await app.keyboard.press("escape");
  await app.press("pick");
  await tap(app, 1880, 1050); // 右下角的「通知中心」
  await app.waitFor("text:按钮 · 通知中心");
  const c = box(app, "composer");
  expect(c.x + c.width).toBeLessThanOrEqual(1920 - 12);
  expect(c.y + c.height).toBeLessThanOrEqual(1024); // 下方放不下，去了按钮上方
  expect(c.y).toBeGreaterThan(1024 - 140); // 仍紧挨着按钮
  // 很大的目标（整块画布 640,252 860×588）：贴着它的下边或上边外侧，左缘对齐，不跑到点击处或屏幕角上
  await app.keyboard.press("escape");
  await app.press("pick");
  await app.hover(SURFACE);
  await app.keyboard.press("up");
  await app.keyboard.press("up");
  await tap(app, 960, 540);
  await app.waitFor("text:滚动区 · 画布");
  const under = box(app, "composer");
  expect(under.x).toBe(640);
  expect(under.y === 840 + 10 || under.y + under.height === 252 - 10).toBe(true);
  // 几乎整屏的框：放进框里、靠右下角
  await app.keyboard.press("escape");
  await app.press("pick");
  await sweep(app, { x: 4, y: 30 }, { x: 1916, y: 1076 });
  await app.waitFor("composer");
  const inside = box(app, "composer");
  expect(inside.x + inside.width).toBeLessThanOrEqual(1916 - 12);
  expect(inside.x + inside.width).toBeGreaterThan(1916 - 40);
  expect(inside.y + inside.height).toBeGreaterThan(1000);
});

test("输入框多行：⇧回车换行、回车记下；长到 8 行为止，始终在屏内；元素与区域不写字不记", async () => {
  const app = await mark();
  await app.press("pick");
  await tap(app, 960, 540);
  await app.waitFor("composer");
  const one = box(app, "composer").height;
  // 没写字就回车：不记，提示写一句
  await app.submit("note");
  await app.waitFor("text:先写一句要改什么，Esc 放弃这条"); // 提醒写在输入框里（占位字），不弹提示条
  expect(app.shows("toast")).toBe(false);
  expect(app.shows("pin-1")).toBe(false);
  expect(app.shows("composer")).toBe(true);
  // ⇧回车 = 换行；输入框随行数长高
  await app.type("note", "第一行");
  await app.keyboard.press("shift+enter");
  await app.type("note", "第二行");
  expect(app.value("note")).toBe("第一行\n第二行");
  await app.waitUntil(() => box(app, "composer").height > one);
  // 很多行：只长到 8 行
  await app.type("note", "\n3\n4\n5\n6\n7\n8\n9\n10\n11");
  await app.wait(100);
  const tall = box(app, "composer");
  expect(tall.height).toBeLessThanOrEqual(one + 7 * 20 + 1);
  expect(tall.y + tall.height).toBeLessThanOrEqual(1080);
  await app.submit("note");
  await app.waitFor("pin-1");
  await app.keyboard.press("escape");
  await handle(app, "history");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("第一行\n第二行")));
});

test("打字的手感与 Looper 一样：系统光标换成自己画的墨线光标；记下键要写了字才亮", async () => {
  // 墨线光标跟着字滑：无头里没有焦点与光标位置事件，只能真机看；这里看记下键的两种样子
  const app = await mark();
  await app.press("pick");
  await tap(app, 960, 540);
  await app.waitFor("composer");
  expect(app.accessibility("save")?.label).toBe("先写一句再记下");
  await app.type("note", "按钮太挤");
  await app.waitUntil(() => app.accessibility("save")?.label === "记下 · 回车");
  await app.clear("note");
  await app.waitUntil(() => app.accessibility("save")?.label === "先写一句再记下");
});

test("一套手势：拖动框区域，⌥ 单击记位置，文字开关开着时拖动框文字；没有工具下拉", async () => {
  const app = await mark();
  await app.press("pick");
  expect(app.menu()).toBeNull(); // 把手上没有系统菜单
  await app.hover(SURFACE);
  await app.waitFor("hint");
  for (const t of ["单击", "选元素", "拖动", "框区域", "⌥ 单击", "记位置", "Esc", "退出"]) expect(app.texts()).toContain(t);
  // 拖动 = 框区域
  await sweep(app, { x: 900, y: 500 }, { x: 1020, y: 585 });
  await app.waitFor("text:区域 120×85");
  await app.keyboard.press("escape");
  // ⌥ 单击 = 点位置，即使点在按钮上
  await app.press("pick");
  await app.keyboard.down("alt");
  await tap(app, 960, 540);
  await app.keyboard.up("alt");
  await app.waitFor("text:点 · 窗口内 (540, 340)");
  await app.keyboard.press("escape");
  // 文字开关：从把手打开，开始拾取且拖动改为框文字；提示随之换
  await handle(app, "textToggle");
  await app.waitFor("hint");
  expect(app.accessibility("textToggle")?.checked).toBe("true");
  expect(app.texts()).toContain("框文字");
  await sweep(app, { x: LINE.x + 2, y: LINE.y + 13 }, { x: LINE.x + 430, y: LINE.y + 13 });
  await app.waitFor("quote");
  expect(app.texts()).toContain("只有在你需要的时候，它才会出现。");
  await app.keyboard.press("escape");
  // 区域框错了也能就地转成文字，已写的话保留
  await app.press("pick");
  await sweep(app, { x: LINE.x - 4, y: LINE.y - 2 }, { x: LINE.x + 430, y: LINE.y + 28 });
  await app.type("note", "精简");
  await app.press("readText");
  await app.waitFor("quote");
  expect(app.value("note")).toBe("精简");
});

test("框文字像选字：从某个字拖到某个字、跨行按阅读顺序；空白处框留着，框旁说没读到并可改成框区域", async () => {
  const app = await mark();
  await handle(app, "textToggle");
  await app.waitFor("hint");
  // 从上一行「退」字前拖到下一行「需要」之后：只取这一段，两行
  await sweep(app, { x: 800, y: LINE.y - 19 }, { x: 820, y: LINE.y + 13 });
  await app.waitFor("quote");
  await app.submit("note");
  await app.waitFor("pin-1");
  const item = journal(app).find((j) => j.op === "saveItem")!.args;
  expect(item.kind).toBe("text");
  expect(item.text).toBe("退到背景里，把注意力留给手上的事。\n只有在你需要");
  expect(item.ocr).toBe(true); // 屏上的字是认出来的，mark.md 另写「识别的字」
  await app.keyboard.press("escape");
  // 空白处：不弹把手旁的提示条，框旁说没读到，点「改成框区域」就是那块区域
  await handle(app, "textToggle");
  await app.waitFor("hint");
  await sweep(app, { x: 1300, y: 760 }, { x: 1420, y: 820 });
  await app.waitFor("asArea");
  expect(app.accessibility("asArea")?.label).toBe("没有读到文字 · 改成框区域");
  expect(app.shows("toast")).toBe(false);
  await app.press("asArea");
  await app.waitFor("text:区域 120×60");
  // 区域转文字没读到：也写在框旁，输入框留着
  await app.press("readText");
  await app.waitFor("text:没有读到文字");
  expect(app.shows("note")).toBe(true);
  // 识字中再关掉文字开关、Esc：一切作废
  await app.keyboard.press("escape");
  expect(app.shows("whisper")).toBe(false);
});

test("拾取中切换文字开关：之后的拖动跟着变，单击仍是选元素", async () => {
  const app = await mark();
  await app.press("pick");
  await handle(app, "textToggle");
  expect(app.accessibility("textToggle")?.checked).toBe("true");
  await app.press("textToggle"); // 再按一次关掉
  expect(app.accessibility("textToggle")?.checked).toBe("false");
  await sweep(app, { x: 900, y: 500 }, { x: 1020, y: 585 });
  await app.waitFor("text:区域 120×85");
  await app.keyboard.press("escape");
  await app.press("pick");
  await app.press("textToggle");
  await tap(app, 960, 540);
  await app.waitFor("text:按钮 · 立即购买");
});

test("框区域：记下框里的字、完整在框里的元素与一句位置；没写字 Esc 即丢，连同冻结的截图", async () => {
  const app = await mark();
  await app.press("pick");
  // 框住整张定价卡片（800,430 320×170）
  await sweep(app, { x: 790, y: 420 }, { x: 1130, y: 610 });
  await app.waitFor("text:区域 340×190");
  await app.type("note", "卡片太挤");
  await app.submit("note");
  await app.waitFor("pin-1");
  const saved = () => journal(app).filter((j) => j.op === "saveItem" && j.args.say === "卡片太挤").map((j) => j.args);
  await app.waitUntil(() => saved().some((i) => i.text && i.inside));
  const item = saved()[saved().length - 1]!;
  expect(item.text).toBe("专业版\n¥ 68 / 月");
  expect(item.ocr).toBe(true); // 替身的识字算截图识别
  expect(item.inside.map((e: any) => e.label)).toEqual(["定价卡片"]);
  expect(item.place).toBe("示例 的「示例 — 定价页」窗口的正中：窗口内 (370, 220) 340×190 pt，宽 34%–66%，高 34%–64%");
  // 小范围：只有细节图；全貌在这扇窗口的概览图上（第一条，画面就是底图，不另写全貌图）
  expect(item.shots).toEqual(["shots/001-crop.png"]);
  expect(item.overview).toEqual({ k: 1, area: { x: 420, y: 200, w: 1080, h: 640 } });
  expect(journal(app).find((j) => j.op === "renderOverview")!.args.marks.map((m: any) => m.label)).toEqual(["1"]);
  // 再框一块，不写字直接 Esc：不记，冻结的截图释放
  await sweep(app, { x: 300, y: 300 }, { x: 400, y: 380 });
  await app.waitFor("composer");
  const id = journal(app).filter((j) => j.op === "freeze")[1]!.args.id;
  await app.keyboard.press("escape");
  await app.waitUntil(() => journal(app).some((j) => j.op === "dropFrozen" && j.args === id));
  expect(journal(app).filter((j) => j.op === "keepFrozen").length).toBe(1);
});

test("确认写进项目并截图；一次 Esc 退出拾取，丢掉未确认的，保留已确认的", async () => {
  const app = await mark();
  await app.press("pick");
  await tap(app, 960, 540);
  await app.type("note", "改成开始试用");
  await app.submit("note");
  await app.waitFor("pin-1");
  await app.waitFor("composer", { state: "gone" });
  // 截图在单击那一刻冻结（早于输入框），确认后才切出全貌与局部两张
  const ops = journal(app).map((j) => j.op);
  expect(ops.indexOf("freeze")).toBeGreaterThanOrEqual(0);
  await app.waitUntil(() => journal(app).some((j) => j.op === "keepFrozen"));
  const kept = journal(app).find((j) => j.op === "keepFrozen")!.args;
  expect(kept.id).toBe(journal(app).find((j) => j.op === "freeze")!.args.id);
  expect(kept.cropDest).toMatch(/\/shots\/001-crop\.png$/);
  expect(kept.contextDest).toMatch(/\/shots\/001-context\.png$/);
  expect(kept.marks).toEqual([{ rect: { x: 900, y: 524, w: 120, h: 32 }, label: "1", point: false }]); // 朱红框与编号画在按钮上
  expect(kept.context).toEqual({ x: 420, y: 200, w: 1080, h: 640 }); // 全貌是目标窗口
  expect(journal(app).some((j) => j.op === "capture")).toBe(false); // 不再事后补截
  // 第二条只写不确认，在输入框里直接按 Esc：冻结的截图一并释放
  await tap(app, 1300, 400);
  await app.type("note", "这句不要");
  await app.keyboard.press("escape");
  await app.waitFor(STAGE, { state: "gone" }).catch(() => undefined);
  expect(app.windowIds()).not.toContain(STAGE);
  const second = journal(app).filter((j) => j.op === "freeze")[1]!.args.id;
  await app.waitUntil(() => journal(app).some((j) => j.op === "dropFrozen" && j.args === second));
  expect(app.shows("pick")).toBe(true);
  await app.waitFor("count");
  await handle(app, "history"); // 历史直接打开当前组
  await app.waitFor("text:改成开始试用");
  expect(app.texts().join("|").includes("这句不要")).toBe(false);
});

test("先在原应用选中文字：开始即是文字批注", async () => {
  const app = await mark({ "preview.selection": "好的工具会退到背景里" });
  await app.keyboard.press("mod+alt+m");
  await app.waitFor("quote");
  expect(app.texts()).toContain("好的工具会退到背景里");
  await app.type("note", "换个说法");
  await app.submit("note");
  await app.waitFor("pin-1");
});

test("输入框里粘贴图片：这条立刻记下拿到编号，图存成 NNN-paste.png，输入框留着；回车只改说明", async () => {
  const app = await mark({ "preview.clipboardImage": "1" });
  await app.press("pick");
  await tap(app, 960, 540);
  await app.type("note", "参考这张");
  await app.paste("note", { files: ["icons/Mark.png"] });
  await app.waitFor("pin-1"); // 已记下
  expect(app.shows("composer")).toBe(true); // 输入框还在
  await app.waitFor("image-1-1"); // 输入框下方一排缩略图
  expect(pasted(app)).toMatch(/\/shots\/001-paste\.png$/);
  expect(app.value("note")).toBe("参考这张[图片 #1]"); // 光标处插入指代
  await app.paste("note", { text: "的配色" });
  expect(app.value("note")).toBe("参考这张[图片 #1]的配色"); // 文字照常插入
  await app.submit("note");
  await app.waitFor("composer", { state: "gone" });
  expect(app.shows("pin-2")).toBe(false); // 回车没有再记一条
  await app.keyboard.press("escape");
  await handle(app, "history");
  await app.waitFor("text:参考这张[图片 #1]的配色");
  expect(app.shows("image-1-1")).toBe(true);
});

test("撤销：把手上的撤销与 ⌘Z 只删这次刚记下的一条，编号一起消失；没有可撤销的时按钮是灰的", async () => {
  const app = await mark();
  await app.hover("handle");
  await app.waitFor("undo");
  expect(app.enabled("undo")).toBe(false);
  await app.press("pick");
  for (const [x, y, say] of [[960, 540, "第一条"], [1300, 400, "第二条"], [700, 300, "第三条"]] as const) {
    await tap(app, x, y);
    await app.type("note", say);
    await app.submit("note");
  }
  await app.waitFor("pin-3");
  // 拾取层有焦点时 ⌘Z：第三条没了
  await app.keyboard.press("mod+z");
  await app.waitFor("pin-3", { state: "gone" });
  await app.waitFor("text:撤销了第 3 条");
  expect(app.shows("pin-2")).toBe(true);
  // 把手上的撤销：第二条没了
  await handle(app, "undo");
  await app.waitFor("pin-2", { state: "gone" });
  expect(app.shows("pin-1")).toBe(true);
  await app.keyboard.press("escape");
  await handle(app, "history");
  await app.waitFor("item-1");
  expect(app.shows("item-2")).toBe(false);
  expect(app.shows("item-3")).toBe(false);
});
