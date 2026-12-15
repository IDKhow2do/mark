/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身系统层：屏幕正中「立即购买」，窗口工具栏右上「分享」「导出」）。
 * [OUTPUT]: 验证 ⇧ 单击把几个元素合成一条（输入框写着几个元素，每个元素一个字母 a、b、c；再点一次去掉；记下后 targets 与概览上的 1a / 1b…），
 *           ⌘ 拖动「把它挪到这里」（箭头、松手处的元素、不写字也能记下，概览与全貌图带箭头的终点）。
 * [POS]: 合成一条与挪动两种手势的端到端回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const SURFACE = "surface-0000000000000001";
const BUY = { x: 960, y: 540 };
const SHARE = { x: 1394, y: 226 };
const EXPORT = { x: 1456, y: 226 };

async function mark(storage: Record<string, string> = {}) {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.seed": "none", ...storage } });
  await app.waitFor("handle");
  await app.press("pick");
  await app.hover(SURFACE);
  return app;
}
const tap = (app: App, p: { x: number; y: number }) =>
  app.touch([{ id: 1, actions: [{ type: "down", target: SURFACE, position: p }, { type: "up" }] }]);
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
const journal = (app: App) => JSON.parse(app.storage()["mock.journal"] ?? "[]") as { op: string; args: any }[];
const last = (app: App, op: string) => journal(app).filter((j) => j.op === op).at(-1)?.args;
// 后台写图与重画概览：等它记进操作记录
async function logged(app: App, op: string) {
  for (let i = 0; i < 40 && !last(app, op); i++) await app.wait(50);
  return last(app, op);
}

test("⇧ 单击合成一条：每个元素一个字母，再点去掉，记下后概览上是 1a、1b", async () => {
  const app = await mark({ "preview.say": "这几个按钮对齐" });
  expect(app.texts()).toContain("⇧ 单击");
  expect(app.texts()).toContain("多选");
  await app.keyboard.down("shift");
  await tap(app, BUY);
  await app.waitFor("composer");
  await tap(app, SHARE);
  await app.waitFor("part-b");
  await tap(app, EXPORT);
  await app.waitFor("part-c");
  await app.waitFor("text:3 个元素：按钮 · 立即购买、按钮 · 分享、按钮 · 导出");
  // 再点一次「分享」：去掉，后面的字母顺上来
  await tap(app, SHARE);
  await app.waitFor("text:2 个元素：按钮 · 立即购买、按钮 · 导出");
  expect(app.layout("part-c")).toBeFalsy();
  await tap(app, SHARE);
  await app.keyboard.up("shift");
  await app.waitFor("text:3 个元素：按钮 · 立即购买、按钮 · 导出、按钮 · 分享");
  await app.press("save");
  await app.waitFor("pin-1c");
  const saved = last(app, "saveItem");
  expect(saved.targets.map((t: any) => t.chain[0].label)).toEqual(["立即购买", "导出", "分享"]);
  expect(saved.target.chain[0].label).toBe("立即购买");
  expect((await logged(app, "renderOverview")).marks.map((m: any) => m.label)).toEqual(["1a", "1b", "1c"]);
  // 不按 ⇧ 单击：换成新的一条，不往里加
  await tap(app, BUY);
  await app.waitFor("text:按钮 · 立即购买");
});

test("⌘ 拖动「挪到这里」：箭头指到松手处，不写字也记下，概览与全貌图带箭头", async () => {
  const app = await mark();
  expect(app.texts()).toContain("⌘ 拖动");
  await app.keyboard.down("mod");
  await sweep(app, BUY, SHARE);
  await app.keyboard.up("mod");
  await app.waitFor("arrow");
  await app.waitFor("text:按钮 · 立即购买 → 按钮 · 分享");
  await app.press("save"); // 没写字：箭头就是要求
  await app.waitFor("pin-1");
  const saved = last(app, "saveItem");
  expect(saved.say).toBe("把它挪到箭头指的地方");
  expect(saved.moveTo.to).toEqual(SHARE);
  expect(saved.moveTo.from).toEqual({ x: 900, y: 524, w: 120, h: 32 });
  expect(saved.moveTo.onto.label).toBe("分享");
  expect((await logged(app, "renderOverview")).marks).toEqual([{ rect: { x: 900, y: 524, w: 120, h: 32 }, label: "1", point: false, to: SHARE }]);
  // 细节图连同松手处一起切
  const kept = last(app, "keepFrozen");
  expect(kept.marks[0].to).toEqual(SHARE);
  expect(kept.crop.y).toBeLessThanOrEqual(SHARE.y);
});
