/**
 * [INPUT]: 依赖 nsh/test、ink 的画法（drawShapes）、橡皮擦的命中（hitShape）与编号的写法（badgeText），design 的 INK 与 C，NSH 的 2D 上下文类型。
 * [OUTPUT]: 验证截图标注的画法：每种样式落成哪些画布调用（圆角、椭圆、实心、直线、燕尾直箭头、渐粗箭头一整块、荧光笔的透明度、带底文字的衬底、空心编号、字母编号）；
 *           手写箭头顺着路走、笔锋由细到粗、两笔勾的头，手画的点磨顺；马赛克按格子逐块取一点放大、格子按全局对齐，模糊整块画一次；橡皮擦点中线、框里、编号与字，点空白不中，叠着时先中上面的。
 * [POS]: 截图画法的单测（无头里没有真画布：记下调用来核对）。导出带上了哪些标注在 snip.test.tsx，真像素在 probes 的验收跑。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import type { CanvasRenderingContext2D } from "nsh";
import { expect, test } from "nsh/test";
import { C, INK } from "./design";
import { badgeText, drawShapes, hitShape, smoothPath, type Shape } from "./ink";

// 记下每个调用与赋值的假画布
function recorder() {
  const calls: { op: string; args: unknown[] }[] = [];
  const state: Record<string, unknown> = {};
  const cx = new Proxy(state, {
    get: (t, k: string) => (k in t ? t[k] : (...args: unknown[]) => (calls.push({ op: k, args }), k === "measureText" ? { width: 10 * String(args[0]).length } : undefined)),
    set: (t, k: string, v) => {
      t[k] = v;
      calls.push({ op: "=" + k, args: [v] });
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { cx, calls, ops: () => calls.map((c) => c.op) };
}
const base = { color: C.mark, size: 1 as const, fill: false };
const draw = (shapes: Shape[], snap?: Parameters<typeof drawShapes>[3]) => {
  const r = recorder();
  drawShapes(r.cx, shapes, { x: 0, y: 0 }, snap);
  return r;
};
const two = [
  { x: 10, y: 10 },
  { x: 110, y: 60 },
];

test("形状：矩形描边、实心填色、圆角、椭圆、直线", () => {
  expect(draw([{ ...base, tool: "shape", kind: "rect", points: two }]).ops()).toContain("rect");
  const filled = draw([{ ...base, tool: "shape", kind: "rect", fill: true, points: two }]).ops();
  expect(filled).toContain("fill");
  expect(filled).not.toContain("stroke");
  const round = draw([{ ...base, tool: "shape", kind: "round", points: two }]);
  const rr = round.calls.find((c) => c.op === "roundRect")!;
  expect(rr.args.slice(0, 4)).toEqual([10, 10, 100, 50]);
  expect(rr.args[4]).toBeLessThanOrEqual(16);
  const ellipse = draw([{ ...base, tool: "shape", kind: "ellipse", points: two }]).calls.find((c) => c.op === "ellipse")!;
  expect(ellipse.args.slice(0, 4)).toEqual([60, 35, 50, 25]);
  const line = draw([{ ...base, tool: "shape", kind: "line", fill: true, points: two }]).ops();
  expect(line).toContain("lineTo");
  expect(line).toContain("stroke");
  expect(line).not.toContain("fill"); // 直线没有实心
});

test("箭头：直箭头一个燕尾头；手写箭头顺着拖过的路、笔锋由细到粗、头是两笔勾的不填色；渐粗是一整块", () => {
  const single = draw([{ ...base, tool: "arrow", kind: "single", points: two }]);
  expect(single.ops().filter((o) => o === "fill").length).toBe(1);
  // 燕尾：头是四个点（尖、一翼、收进去的那一点、另一翼）
  expect(single.ops().filter((o) => o === "lineTo").length).toBe(1 + 3);
  const path = [{ x: 10, y: 200 }, { x: 60, y: 120 }, { x: 140, y: 90 }, { x: 220, y: 110 }];
  const hand = draw([{ ...base, tool: "arrow", kind: "curve", points: path }]);
  expect(hand.ops()).not.toContain("fill");
  const widths = hand.calls.filter((c) => c.op === "=lineWidth").map((c) => c.args[0] as number);
  // 第一个是 drawOne 的默认线宽；之后每段一个，由细到粗，最后两根倒钩用整宽
  const body = widths.slice(1, -1);
  expect(body[0]!).toBeLessThan(INK.widths[1]! * 0.6);
  expect(body[body.length - 1]!).toBe(INK.widths[1]!);
  for (let i = 1; i < body.length; i++) expect(body[i]!).toBeGreaterThanOrEqual(body[i - 1]!);
  // 头朝着路的末尾：两根倒钩都从终点出发
  const tips = hand.calls.filter((c) => c.op === "moveTo").slice(-2);
  for (const t of tips) expect(t.args).toEqual([220, 110]);
  // 只有起止两点（工具条里的小样）也画得出
  expect(draw([{ ...base, tool: "arrow", kind: "curve", points: two }]).ops()).toContain("stroke");
  const taper = draw([{ ...base, tool: "arrow", kind: "taper", points: two }]).ops();
  expect(taper.filter((o) => o === "fill").length).toBe(1);
  expect(taper).not.toContain("stroke");
});

test("手画的一串点磨顺：去掉挨得太近的碎点，首尾不动；画笔走曲线不再一折一折", () => {
  const jitter = [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 20, y: 0 }, { x: 40, y: 20 }, { x: 41, y: 20 }, { x: 60, y: 20 }];
  const out = smoothPath(jitter);
  expect(out[0]).toEqual({ x: 0, y: 0 });
  expect(out[out.length - 1]).toEqual({ x: 60, y: 20 });
  expect(out.some((p) => p.x === 0.5)).toBe(false);
  expect(smoothPath(two)).toEqual(two);
  const pen = draw([{ ...base, tool: "pen", kind: "pen", points: jitter }]).ops();
  expect(pen).toContain("quadraticCurveTo");
});

test("画笔与荧光笔、带底文字、空心与字母编号", () => {
  const marker = draw([{ ...base, tool: "pen", kind: "marker", points: two }]).calls;
  expect(marker.find((c) => c.op === "=globalAlpha")?.args[0]).toBe(INK.markerAlpha);
  expect(marker.find((c) => c.op === "=lineWidth" && c.args[0] === INK.widths[1]! * INK.marker)).toBeTruthy();
  const label = draw([{ ...base, tool: "text", kind: "label", points: [{ x: 10, y: 10 }], text: "看这里" }]);
  expect(label.ops()).toContain("roundRect");
  expect(label.calls.filter((c) => c.op === "=fillStyle").map((c) => c.args[0])).toEqual([C.mark, C.inverse]);
  const plain = draw([{ ...base, tool: "text", kind: "plain", points: [{ x: 10, y: 10 }], text: "看这里" }]);
  expect(plain.ops()).not.toContain("roundRect");
  const ring = draw([{ ...base, tool: "number", kind: "ring", points: [{ x: 50, y: 50 }], n: 3 }]);
  expect(ring.ops()).toContain("stroke");
  expect(ring.calls.find((c) => c.op === "fillText")?.args[0]).toBe("3");
  expect(badgeText({ kind: "letter", n: 1 })).toBe("A");
  expect(badgeText({ kind: "letter", n: 26 })).toBe("Z");
  expect(badgeText({ kind: "letter", n: 27 })).toBe("AA");
  expect(badgeText({ kind: "solid", n: 27 })).toBe("27");
});

test("打码：马赛克逐格取一个像素放大，格子按全局对齐；模糊整块画一次；没截下的底图就不画", () => {
  const snap = { frame: { x: 0, y: 0, w: 1000, h: 800 }, blur: "/tmp/b.png", blurScale: 0.5 };
  const cell = INK.cells[1]!;
  const r = { x: 5, y: 5, w: 4 * cell, h: 2 * cell };
  const mosaic = draw([{ ...base, tool: "mosaic", kind: "mosaic", points: [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y + r.h }] }], snap);
  const blocks = mosaic.calls.filter((c) => c.op === "drawImage");
  // 起点 5 落在第 0 格里：横 5 格、竖 3 格
  expect(blocks.length).toBe(5 * 3);
  for (const b of blocks) {
    expect(b.args.slice(3, 5)).toEqual([1, 1]);
    expect(b.args.slice(7, 9)).toEqual([cell, cell]);
    expect((b.args[5] as number) % cell).toBe(0);
  }
  const blur = draw([{ ...base, tool: "mosaic", kind: "blur", points: [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y + r.h }] }], snap);
  expect(blur.calls.filter((c) => c.op === "drawImage").length).toBe(1);
  expect(draw([{ ...base, tool: "mosaic", kind: "mosaic", points: two }]).ops()).not.toContain("drawImage");
});

test("橡皮擦：点中线、框里、编号与字；点空白不中；叠着时先中上面那一笔", () => {
  const rect: Shape = { ...base, tool: "shape", kind: "rect", points: two };
  const line: Shape = { ...base, tool: "shape", kind: "line", points: [{ x: 0, y: 200 }, { x: 200, y: 200 }] };
  const arrow: Shape = { ...base, tool: "arrow", kind: "curve", points: [{ x: 0, y: 300 }, { x: 100, y: 260 }, { x: 200, y: 300 }] };
  const pen: Shape = { ...base, tool: "pen", kind: "pen", points: [{ x: 300, y: 0 }, { x: 300, y: 100 }, { x: 400, y: 100 }] };
  const badge: Shape = { ...base, tool: "number", kind: "solid", points: [{ x: 500, y: 500 }], n: 1 };
  const text: Shape = { ...base, tool: "text", kind: "plain", points: [{ x: 600, y: 600 }], text: "这里" };
  const over: Shape = { ...base, tool: "shape", kind: "ellipse", points: [{ x: 50, y: 20 }, { x: 90, y: 50 }] };
  const all = [rect, line, arrow, pen, badge, text, over];
  expect(hitShape(all, { x: 20, y: 40 })).toBe(0); // 框里
  expect(hitShape(all, { x: 100, y: 203 })).toBe(1); // 线旁 3pt
  expect(hitShape(all, { x: 100, y: 210 })).toBe(-1); // 线外 10pt
  expect(hitShape(all, { x: 100, y: 263 })).toBe(2); // 手写箭头顺着拖过的路：往上拱到 y 260
  expect(hitShape(all, { x: 100, y: 300 })).toBe(-1); // 起止连线上没有它
  expect(hitShape(all, { x: 350, y: 102 })).toBe(3);
  expect(hitShape(all, { x: 505, y: 505 })).toBe(4);
  expect(hitShape(all, { x: 620, y: 610 })).toBe(5);
  expect(hitShape(all, { x: 70, y: 35 })).toBe(6); // 椭圆叠在矩形上：先中上面的
  expect(hitShape(all, { x: 900, y: 900 })).toBe(-1);
});
