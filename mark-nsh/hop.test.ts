/**
 * [INPUT]: 依赖 nsh/test、hop.ts 的纯函数（springAt、slotX、hopDistance、hopPose、Hop）、design 的 M.hop。
 * [OUTPUT]: 验证换边一跳的曲线：弹簧解析解对得上（起点、速度）；从静止起跳先预备再跳，进度连续、越过终点至多一次且不超过 5%，
 *           笔沿弧最高 arc、空中拉长、落地压扁都有界，约 320–420ms 落定；半空中折返时屏上的位置连续、不重来；镜像排布对得上。
 * [POS]: 换边一跳的单测。拖动中只跳一次、外框零偏差在 drag.test.tsx。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, test } from "nsh/test";
import { M } from "./design";
import { PILL, type Side } from "./geometry";
import { Hop, hopDistance, hopPose, slotX, springAt } from "./hop";

test("弹簧解析解：起点就是起点，速度是位置的导数，最后停在终点", () => {
  for (const [from, v0] of [
    [0, 0],
    [0.4, -3],
    [1.2, 5],
  ] as const) {
    expect(Math.abs((springAt(0, from, v0).x) - (from))).toBeLessThan(1e-9);
    expect(Math.abs((springAt(0, from, v0).v) - (v0))).toBeLessThan(1e-9);
    for (const t of [0.01, 0.05, 0.12, 0.3]) {
      const h = 1e-6;
      const slope = (springAt(t + h, from, v0).x - springAt(t - h, from, v0).x) / (2 * h);
      expect(Math.abs(slope - springAt(t, from, v0).v)).toBeLessThan(1e-3);
    }
    expect(Math.abs(springAt(2, from, v0).x - 1)).toBeLessThan(1e-4);
  }
});

test("镜像排布：朝右时抓手在左、笔在右，朝左时对调，都在把手里", () => {
  const r = slotX("right"),
    l = slotX("left");
  expect(r.grip).toBeLessThan(r.pen);
  expect(l.pen).toBeLessThan(l.grip);
  for (const s of [r, l]) {
    expect(s.grip).toBeGreaterThanOrEqual(0);
    expect(s.pen).toBeGreaterThanOrEqual(0);
    expect(s.grip + 6).toBeLessThanOrEqual(PILL.w);
    expect(s.pen + 30).toBeLessThanOrEqual(PILL.w);
  }
  // 换边的平移正好把新位置带回旧位置
  expect(hopDistance("left")).toEqual({ pen: r.pen - l.pen, grip: r.grip - l.grip });
  expect(hopDistance("right")).toEqual({ pen: l.pen - r.pen, grip: l.grip - r.grip });
});

// 屏上的样子：新排布的位置加上这一刻的平移
const screenPen = (book: Hop, t: number, side: Side) => {
  const { p, g, a } = book.at(t);
  const pose = hopPose(p.x, g.x, a, side);
  return { x: slotX(side).pen + pose.pen.x, y: pose.pen.y, grip: slotX(side).grip + pose.grip.x, pose };
};

test("从静止起跳：先预备压扁，再沿弧跳过去；连续、越过至多一次、有界，约 320–420ms 落定", () => {
  const book = new Hop();
  const run = book.flip(0);
  expect(run.anticipate).toBe(true);
  const side: Side = "left";
  const start = screenPen(book, 0, side);
  // 起跳那一刻还在旧位置（朝右时的笔位）
  expect(Math.abs((start.x) - (slotX("right").pen))).toBeLessThan(1e-9);
  let last = start,
    top = 0,
    overs = 0,
    above = false,
    settled = -1;
  for (let t = 1; t <= 800; t++) {
    const now = screenPen(book, t, side);
    // 每毫秒挪不到 0.5pt：没有跳变
    expect(Math.abs(now.x - last.x)).toBeLessThan(0.5);
    expect(Math.abs(now.y - last.y)).toBeLessThan(0.5);
    expect(Math.abs(now.grip - last.grip)).toBeLessThan(0.5);
    top = Math.min(top, now.y);
    // 缩放有界：拉长、压扁都在一成以内
    for (const s of [now.pose.pen.sx, now.pose.pen.sy, now.pose.grip.sx, now.pose.grip.sy]) {
      expect(s).toBeGreaterThan(0.9);
      expect(s).toBeLessThan(1.1);
    }
    const p = book.at(t).p.x;
    expect(p).toBeLessThan(1.05); // 越过不超过 5%
    if (p > 1.005 && !above) overs++;
    above = p > 1.005;
    if (settled < 0 && book.resting(t)) settled = t;
    if (settled >= 0) expect(book.resting(t) || Math.abs(1 - p) < 0.002).toBe(true);
    last = now;
  }
  // 预备：起跳前两个都压扁了
  expect(book.at(M.hop.anticipate - 1).a).toBeGreaterThan(0.9);
  expect(Math.abs((hopPose(0, 0, 1, side).pen.sy) - (1 - M.hop.squash))).toBeLessThan(1e-9);
  // 弧：最高接近 arc
  expect(-top).toBeGreaterThan(M.hop.arc * 0.9);
  expect(-top).toBeLessThanOrEqual(M.hop.arc + 1e-9);
  expect(overs).toBeLessThanOrEqual(1); // 跟随动作至多回弹一次
  // 落定：屏上已到新位置，总时长约 320–420ms
  expect(Math.abs((last.x) - (slotX(side).pen))).toBeLessThan(1e-2);
  expect(Math.abs((last.grip) - (slotX(side).grip))).toBeLessThan(1e-2);
  const visible = (() => {
    for (let t = 800; t > 0; t--) {
      const s = screenPen(book, t, side);
      if (Math.abs(s.x - slotX(side).pen) > 0.5 || Math.abs(s.grip - slotX(side).grip) > 0.5) return t;
    }
    return 0;
  })();
  console.log(`换边一跳：笔与抓手看得出的动作 ${visible}ms，进度落定 ${settled}ms，弧高 ${(-top).toFixed(2)}pt`);
  expect(visible).toBeGreaterThanOrEqual(320);
  expect(visible).toBeLessThanOrEqual(420);
});

test("半空中折返：屏上位置连续，从当下的速度接着走，不重来、不再预备", () => {
  for (const at of [30, 90, 150, 220]) {
    const book = new Hop();
    book.flip(0); // 朝右 → 朝左
    const before = screenPen(book, at, "left");
    const back = book.flip(at); // 又拖回去：朝左 → 朝右
    expect(back.anticipate).toBe(false);
    const after = screenPen(book, at, "right");
    expect(Math.abs(after.x - before.x)).toBeLessThan(1e-9);
    expect(Math.abs(after.y - before.y)).toBeLessThan(1e-9);
    expect(Math.abs(after.grip - before.grip)).toBeLessThan(1e-9);
    // 之后照样连续，并回到朝右的位置
    let last = after;
    for (let t = at + 1; t <= at + 800; t++) {
      const now = screenPen(book, t, "right");
      expect(Math.abs(now.x - last.x)).toBeLessThan(0.5);
      last = now;
    }
    expect(Math.abs((last.x) - (slotX("right").pen))).toBeLessThan(1e-2);
  }
});
