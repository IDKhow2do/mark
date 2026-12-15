/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身系统层；preview.clipboardImage 假装剪贴板里有图，Storage "mock.journal" 记着写图与删图）。
 * [OUTPUT]: 验证就地输入框里粘贴图片：两张图各自插入「[图片 #k]」、下方一排方形缩略图带 #k；退格删到指代整块删、图还在；
 *           去掉一张（悬停出 ×）：缩略图与说明里的指代一起去掉、别的编号不变，撤销放回，时限过了才删文件；
 *           点缩略图看大图：写着第几张，←/→ 换一张，Esc 先关看图、输入框留着，点压暗的底也关；
 *           记下后说明存的是「[图片 #k]」（mark.md 写成链接由 os/ 的 Rust 测试）。
 * [POS]: 粘贴图片界面的端到端回归。规则的单测在 attach.test.ts。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const SURFACE = "surface-0000000000000001";
const TOAST = 2600; // duration-toast 之后才删文件（留一点余量）
const journal = (app: App) => JSON.parse(app.storage()["mock.journal"] ?? "[]") as { op: string; args: any }[];
const ops = (app: App, op: string) => journal(app).filter((j) => j.op === op).map((j) => j.args);
const tap = (app: App, x: number, y: number) =>
  app.touch([{ id: 1, actions: [{ type: "down", target: SURFACE, position: { x, y } }, { type: "up" }] }]);

// 选中「立即购买」，写一句，粘两张图
async function twoImages() {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.seed": "none", "preview.clipboardImage": "1" } });
  await app.waitFor("handle");
  await app.press("pick");
  await tap(app, 960, 540);
  await app.type("note", "按钮改成");
  await app.paste("note", { files: ["icons/Mark.png"] });
  await app.waitFor("image-1-1");
  await app.type("note", "这样，别像");
  await app.paste("note", { files: ["icons/Mark.png"] });
  await app.waitFor("image-1-2");
  return app;
}

test("粘两张图：各自插入指代，下方一排缩略图带 #k；退格删到指代整块删、图还在", async () => {
  const app = await twoImages();
  expect(app.value("note")).toBe("按钮改成[图片 #1]这样，别像[图片 #2]");
  expect(app.texts()).toContain("#1");
  expect(app.texts()).toContain("#2");
  const thumb = app.layout("image-1-1")!;
  expect(thumb.width).toBe(56);
  expect(thumb.height).toBe(56);
  // 缩略图在输入框下方，输入框跟着长高
  expect(thumb.y).toBeGreaterThan(app.layout("note")!.y);
  await app.keyboard.press("backspace");
  expect(app.value("note")).toBe("按钮改成[图片 #1]这样，别像");
  expect(app.shows("image-1-2")).toBe(true);
});

test("去掉一张：缩略图与指代一起去掉，别的编号不变；撤销放回，时限过了才删文件", async () => {
  const app = await twoImages();
  await app.hover("image-1-1");
  await app.press("unimage-1-1");
  await app.waitFor("image-1-1", { state: "gone" });
  expect(app.shows("image-1-2")).toBe(true);
  expect(app.value("note")).toBe("按钮改成这样，别像[图片 #2]");
  expect(ops(app, "deleteShot")).toEqual([]); // 撤销的时限内文件还在
  await app.press("image-undo");
  await app.waitFor("image-1-1");
  expect(app.value("note")).toBe("按钮改成[图片 #1]这样，别像[图片 #2]");
  // 再去掉一次，不撤销：时限过了删文件
  await app.hover("image-1-2");
  await app.press("unimage-1-2");
  await app.waitFor("image-1-2", { state: "gone" });
  await app.wait(TOAST);
  expect(ops(app, "deleteShot").map((a) => a.shot)).toEqual(["shots/001-paste-2.png"]);
  expect(app.shows("image-undo")).toBe(false);
});

test("看大图：写着第几张，←/→ 换一张，Esc 先关看图、输入框留着；点压暗的底也关", async () => {
  const app = await twoImages();
  await app.press("image-1-2");
  await app.waitFor("viewer");
  expect(app.texts()).toContain("#2 · 2/2");
  await app.keyboard.press("left");
  expect(app.texts()).toContain("#1 · 1/2");
  await app.keyboard.press("right");
  expect(app.texts()).toContain("#2 · 2/2");
  expect(app.value("note")).toBe("按钮改成[图片 #1]这样，别像[图片 #2]"); // 换图不动输入框
  await app.keyboard.press("escape");
  await app.waitFor("viewer", { state: "gone" });
  expect(app.shows("composer")).toBe(true);
  // 点图不关，点压暗的底才关
  await app.press("image-1-1");
  await app.waitFor("viewer");
  await app.press("viewer-image");
  expect(app.shows("viewer")).toBe(true);
  await app.press("viewer", { position: { x: 4, y: 4 } });
  await app.waitFor("viewer", { state: "gone" });
  expect(app.shows("composer")).toBe(true);
});

test("记下后说明存的是「[图片 #k]」，指向这条的图", async () => {
  const app = await twoImages();
  await app.submit("note");
  await app.waitFor("composer", { state: "gone" });
  const last = ops(app, "saveItem").at(-1);
  expect(last.say).toBe("按钮改成[图片 #1]这样，别像[图片 #2]");
  expect(last.shots).toContain("shots/001-paste.png");
  expect(last.shots).toContain("shots/001-paste-2.png");
});
