/**
 * [INPUT]: 依赖 nsh/test、pick 的手势（down / up / save）、projects 的 removeItem、overview 的 imageTokens、system 的 install、
 *           os.mock.ts 的假屏幕（一扇示例窗口：工具栏三个按钮、左侧三行、正中的定价卡片与「立即购买」）。
 * [OUTPUT]: 验证交给 Agent 的图：同一扇窗口九条只出一张概览，编号 1–9 都画上；细节图只给小范围；九条的图加起来不到 6k token；
 *           删一条后重画概览、去掉它的编号；窗口变了或框嵌套时这条另有全貌图。
 * [POS]: 交接格式的单测（overview.ts 与 scene.ts 的取舍规则）。像素与画框的正确性在 Rust 的 frozen / shots 单测里。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, test } from "nsh/test";
import type { Keep, Kept, Overview, Point, Rect, Shot } from "./os";
import { createMockOS, type MockOptions } from "./os.mock";
import { imageTokens } from "./overview";
import { down, save, say, start, stop, up } from "./pick";
import { createProject, current, removeItem } from "./projects";
import { asyncOf, install, os } from "./system";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// 假屏幕 1920×1080：示例窗口 (420, 200) 1080×640
const CLICKS: Point[] = [
  { x: 518, y: 226 }, // 返回
  { x: 1394, y: 226 }, // 分享
  { x: 1466, y: 226 }, // 导出
  { x: 530, y: 289 }, // 首页
  { x: 530, y: 329 }, // 价格
  { x: 530, y: 369 }, // 博客
  { x: 960, y: 540 }, // 立即购买
  { x: 884, y: 460 }, // 专业版
];
const BIG: [Point, Point] = [{ x: 650, y: 560 }, { x: 1480, y: 835 }]; // 一大块区域（窗口的三成多）：不要细节图

function setup(options: MockOptions = {}) {
  const mock = createMockOS(options);
  const kept: { spec: Keep; out: Kept }[] = [];
  const drawn: { spec: Overview; out: Shot }[] = [];
  // 后台版本记下每次写图与画概览的入参和结果
  const watched = {
    ...mock,
    keepFrozen: (id: number, spec: Keep) => {
      const out = mock.keepFrozen(id, spec);
      kept.push({ spec, out });
      return out;
    },
    renderOverview: (spec: Overview) => {
      const out = mock.renderOverview(spec);
      drawn.push({ spec, out });
      return out;
    },
  };
  install(mock, asyncOf(watched));
  createProject(); // 每个测试一个新组，编号从 1 起
  return { kept, drawn };
}
async function pick(from: Point, to: Point = from, note = "改一下") {
  down(from);
  await up(to);
  say.set(note);
  save();
  await wait(5);
}
const settled = async (n: number, drawn: unknown[]) => {
  for (let i = 0; i < 100 && drawn.length < n; i++) await wait(5);
};
const labels = (o: Overview) => o.marks.map((m) => m.label);

test("同一扇窗口九条：一张概览编号齐全，细节图只给小范围，图加起来不到 6k token", async () => {
  const { kept, drawn } = setup();
  await start();
  for (const p of CLICKS) await pick(p);
  await pick(...BIG);
  await settled(9, drawn);
  stop();
  const last = drawn.at(-1)!;
  expect(last.spec.dest).toMatch(/\/shots\/overview-1\.png$/);
  expect(last.spec.base).toMatch(/\/shots\/window-1\.png$/);
  expect(labels(last.spec)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  expect(new Set(drawn.map((d) => d.spec.dest)).size).toBe(1); // 只有一张概览
  // 细节图：八个小元素有，一大块区域没有；画面没变，谁也不另写全貌图
  expect(kept.slice(0, 8).every((k) => !!k.spec.cropDest)).toBe(true);
  expect(kept[8]!.spec.cropDest).toBeUndefined();
  expect(kept.flatMap((k) => k.out.shots).some((s) => s.path.endsWith("-context.png"))).toBe(false);
  // Agent 看图的开销：一张概览 + 各条细节
  const shots = [last.out, ...kept.flatMap((k) => k.out.shots)];
  const tokens = shots.reduce((sum, s) => sum + imageTokens(s.pixels.w, s.pixels.h), 0);
  console.log(`九条的图：${shots.length} 张，约 ${tokens} token（概览 ${last.out.pixels.w}×${last.out.pixels.h}）`);
  expect(tokens).toBeLessThan(6000);
  // 条目都记着画在第 1 张概览上，元素带着读到的字
  const items = os().items(current()!);
  expect(items.every((i) => i.overview?.k === 1)).toBe(true);
  expect(items.find((i) => i.n === 8)!.text).toBe("专业版");
});

test("删掉一条：概览重画，去掉它的编号", async () => {
  const { drawn } = setup();
  await start();
  for (const p of CLICKS.slice(0, 3)) await pick(p);
  await settled(3, drawn);
  stop();
  const before = drawn.length;
  removeItem(current()!, 2);
  await settled(before + 1, drawn);
  expect(labels(drawn.at(-1)!.spec)).toEqual(["1", "3"]);
});

test("窗口变了、或框嵌在同窗口的框里：这一条另写自己的全貌图", async () => {
  const changed = setup({ changedScene: true });
  await start();
  await pick(CLICKS[0]!);
  await pick(CLICKS[1]!);
  await settled(2, changed.drawn);
  stop();
  expect(changed.kept[0]!.out.scene).toBe("new");
  expect(changed.kept[1]!.out.scene).toBe("differs");
  expect(changed.kept[1]!.out.shots.some((s) => s.path.endsWith("002-context.png"))).toBe(true);
  // 嵌套：先框整张定价卡片，再点卡片里的按钮
  const nested = setup();
  await start();
  const card: Rect = { x: 800, y: 430, w: 320, h: 170 };
  await pick({ x: card.x + 2, y: card.y + 2 }, { x: card.x + card.w - 2, y: card.y + card.h - 2 });
  await pick({ x: 960, y: 540 });
  await settled(2, nested.drawn);
  stop();
  expect(nested.kept[0]!.spec.forceContext).toBe(false);
  expect(nested.kept[1]!.spec.forceContext).toBe(true);
});
