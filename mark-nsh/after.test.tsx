/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身预置「官网改版」三条：两条带细节图，一条只记了字）、after 的 beforeOf。
 * [OUTPUT]: 验证改后图：mark://reshoot 链接按应用包名与窗口标题找回窗口、切改前那一块、写 shots/NNN-after.png，
 *           面板里改前改后并排；窗口关了时每条写明没找到窗口；认不得的链接（不是已有的组）不拍；面板上的「拍改后图」按钮。
 * [POS]: 改完之后对照的端到端回归。真实窗口里找回与单独截图由 os/ 的 Rust 与夹具验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const PROJECT = "/Users/mark/Mark/官网改版";
const LINK = "mark://reshoot?project=" + encodeURIComponent(PROJECT);
const journal = (app: App) => JSON.parse(app.storage()["mock.journal"] ?? "[]") as { op: string; args: any }[];
const reshoots = (app: App) => journal(app).filter((j) => j.op === "reshoot").map((j) => j.args);

async function mark(storage: Record<string, string> = {}) {
  const app = await open("./Preview.tsx", { platform: "macos", storage });
  await app.waitFor("handle");
  await app.wait(200);
  return app;
}

test("链接：按窗口找回、切改前那一块，写 NNN-after.png，面板里改前改后并排", async () => {
  const app = await mark();
  await app.openWithUrl(LINK);
  await app.waitFor("after-1");
  const shots = reshoots(app);
  // 只记了字的第 3 条没有改前图，不拍
  expect(shots.map((s) => s.dest)).toEqual([`${PROJECT}/shots/001-after.png`, `${PROJECT}/shots/002-after.png`]);
  expect(shots[0]).toMatchObject({ bundle: "dev.mark.sample", title: "示例 — 定价页", before: `${PROJECT}/shots/001-crop.png` });
  // 第 1 条改前那一块就是按钮本身，第 2 条是框
  expect(shots[0].area).toEqual({ x: 900, y: 524, w: 120, h: 32 });
  expect(shots[1].area).toEqual({ x: 800, y: 430, w: 320, h: 170 });
  for (const id of ["before-1", "after-1", "before-2", "after-2"]) expect(app.shows(id)).toBe(true);
  expect(app.shows("after-3")).toBe(false);
  expect(app.texts()).toContain("改后图：拍了 2 条");
});

test("窗口关了：每条写明没找到窗口，不报整体失败", async () => {
  const app = await mark({ "preview.windowGone": "1" });
  await app.openWithUrl(LINK);
  await app.waitFor("after-missing-1");
  expect(app.shows("after-missing-2")).toBe(true);
  expect(app.texts().some((t) => t.includes("没找到窗口「示例 — 定价页」"))).toBe(true);
  expect(app.texts()).toContain("改后图：拍了 0 条，2 条没拍成");
});

test("认不得的链接不拍：不是已有的组、别的动作", async () => {
  const app = await mark();
  for (const bad of ["mark://reshoot?project=%2Fetc", "mark://reshoot", "mark://delete?project=" + encodeURIComponent(PROJECT)]) {
    await app.openWithUrl(bad);
    await app.waitFor("text:认不得这个链接：只认 mark://reshoot?project=<已有的组>");
  }
  expect(reshoots(app)).toEqual([]);
});

test("面板上的「拍改后图」按钮", async () => {
  const app = await mark();
  await app.hover("handle");
  await app.waitFor("history");
  await app.press("history");
  await app.waitFor("library");
  await app.press("back");
  await app.press("project-官网改版");
  await app.press("reshoot");
  await app.waitFor("after-2");
  expect(reshoots(app).length).toBe(2);
});
