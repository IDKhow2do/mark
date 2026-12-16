/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身系统层与预置项目）、sources.json（部件 → 文件:行）。
 * [OUTPUT]: 验证 Mark 能批注自己：拾取中点把手、展开后的按钮、项目面板或审阅下拉，取到 Mark 自己的部件链（组件名 + 源码行），
 *           记为 change-software，截图保留 Mark 的窗口，复制的提示词单列这几条和源码目录。
 * [POS]: 自标注的端到端回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";
import sources from "./sources.json";

const SURFACE = "surface-0000000000000001";
const SOURCE_DIR = "/Users/mark/src/stem/mark-nsh";
const journal = (app: App) => JSON.parse(app.storage()["mock.journal"] ?? "[]") as { op: string; args: any }[];
// 某扇窗口里一个部件的中心，换成全局点（拾取层铺满主屏，原点为 0）
function centerOf(app: App, win: string, id: string) {
  const o = app.window(win).state()!.bounds.origin;
  const l = app.layout(id)!;
  return { x: o.x + l.x + l.width / 2, y: o.y + l.y + l.height / 2 };
}
const tap = (app: App, p: { x: number; y: number }) =>
  app.touch([{ id: 1, actions: [{ type: "down", target: SURFACE, position: p }, { type: "up" }] }]);

test("点把手：取到 Mark 自己的部件，记为改 Mark 本身，截图保留 Mark 的窗口", async () => {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.seed": "none" } });
  await app.waitFor("handle");
  await app.wait(200);
  // 抓手：拾取中把手只有按钮接指针，抓手透给拾取层
  const o = app.window("handle").state()!.bounds.origin;
  const h = app.layout("handle")!;
  const grip = { x: o.x + h.x + 12, y: o.y + h.y + 20 };
  await app.press("pick");
  await tap(app, grip);
  await app.waitFor("text:Mark · 抓手");
  await app.type("note", "抓手离按钮再远一点");
  await app.submit("note");
  await app.waitFor("pin-1");
  // 选中那一刻冻结的整屏留着 Mark 的把手与面板
  const frozen = journal(app).filter((j) => j.op === "freeze");
  expect(frozen.length).toBe(1);
  expect(frozen[0]!.args.includeSelf).toBe(true);
  await app.keyboard.press("escape");
  await app.hover("handle");
  await app.waitFor("history");
  await app.press("history");
  await app.press("copyPrompt");
  await app.waitFor("text:已复制，下一条进新组");
  const prompt = app.clipboard() ?? "";
  expect(prompt).toContain("1 条是对 Mark 本身的修改请求");
  expect(prompt).toContain("源码在 `" + SOURCE_DIR + "`");
  expect(prompt).toContain(`- 第 1 条 · Grip · ${sources["Grip"]}`);
});

test("快捷键开始时项目面板留着，面板里的一行也能选中批注", async () => {
  const app = await open("./Preview.tsx", { platform: "macos" });
  await app.waitFor("handle");
  await app.hover("handle");
  await app.waitFor("history");
  await app.press("history");
  await app.press("back");
  await app.press("project-官网改版");
  await app.waitFor("item-2");
  const row = centerOf(app, "library", "text-2"); // 点这条的字（行里的图自成一个部件）
  await app.keyboard.press("mod+alt+m");
  await app.wait(100);
  expect(app.shows("library")).toBe(true);
  await tap(app, row);
  await app.waitFor("text:Mark · 批注行");
  expect(app.shows("library")).toBe(false); // 输入框出现，面板收起免得挡住它
  await app.keyboard.press("escape");
});

test("快捷键开始时审阅下拉也留着，下拉里的一条能选中批注", async () => {
  const app = await open("./Preview.tsx", { platform: "macos" });
  await app.waitFor("handle");
  await app.hover("handle");
  await app.waitFor("review");
  await app.press("review");
  await app.waitFor("review-row-1");
  const row = centerOf(app, "review", "review-row-1");
  await app.keyboard.press("mod+alt+m");
  await app.wait(100);
  expect(app.shows("review-panel")).toBe(true);
  await tap(app, row);
  await app.waitFor("text:Mark · 审阅的一条");
  expect(app.shows("review-panel")).toBe(false); // 输入框出现，下拉收起免得挡住它
  await app.keyboard.press("escape");
});

test("展开后的新按钮也能被批注：拾取中点「撤销」，取到 Pill.undo 与它的源码行", async () => {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.seed": "none" } });
  await app.waitFor("handle");
  await app.wait(200);
  await app.press("pick");
  await app.hover("handle");
  await app.waitFor("undo");
  const at = centerOf(app, "handle", "undo");
  await tap(app, at);
  await app.waitFor("text:Mark · 撤销");
  await app.type("note", "撤销要更显眼");
  await app.submit("note");
  await app.waitFor("pin-1");
  for (const name of ["Pill.mark", "Pill.text", "Pill.handoff", "Pill.newGroup", "Pill.history", "Pill.undo", "HandleTip", "Settings"] as const)
    expect(sources[name]).toMatch(/^(Handle|Library)\.tsx:\d+$/);
});
