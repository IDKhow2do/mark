/**
 * [INPUT]: 依赖 nsh/test 与 geometry.ts 的纯函数。
 * [OUTPUT]: 验证拖动跟手（含两块不同缩放的显示器）、贴边与拉回、磁吸（单调、连续、范围外零偏差、偏差不超过磁吸距离、角上滞后、两屏相接的边不吸）、就地输入的贴近与夹紧、面板摆放、元素名小签避开程序坞。
 * [POS]: 几何规则的单测，不开窗口。拖动的端到端验证在 drag.test.tsx。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, test } from "nsh/test";
import { anchorNear, beside, center, chipAt, composerAnchor, follow, hintOnTop, HOP_HYST, MAGNET, MARGIN, OPEN, PILL, pulled, pullOf, settle, sideOf, TAB, unsnap, type Screen } from "./geometry";

// 左边一块 2x 的 1440×900，右边一块 1x 的 1920×1080，顶边不齐
const RETINA: Screen = { id: "a", frame: { x: 0, y: 0, w: 1440, h: 900 }, visible: { x: 0, y: 25, w: 1440, h: 875 }, scale: 2 };
const PLAIN: Screen = { id: "b", frame: { x: 1440, y: -180, w: 1920, h: 1080 }, visible: { x: 1440, y: -180, w: 1920, h: 1040 }, scale: 1 };
const BOTH = [RETINA, PLAIN];

test("单击跨屏窗口以点击处为准，靠边避开任务栏，输入多行不换边", () => {
  const window = { x: 0, y: -180, w: 3360, h: 1080 };
  const v = PLAIN.visible;
  const place = (x: number, y: number, h = 86) =>
    anchorNear(composerAnchor(window, { x, y }), { w: 340, h }, v, 226);
  expect(place(2000, -90)).toMatchObject({ x: 2000, y: -44 });
  expect(place(3350, 849)).toMatchObject({ x: 3008, y: 717 });
  expect(place(3350, 849, 226)).toMatchObject({ x: 3008, y: 577 });
  expect(composerAnchor(window)).toEqual(window);
});

test("拖动只看指针走过的距离，跨屏与缩放无关", () => {
  const start = { x: 700, y: 400 };
  // 指针一路从左屏走到右屏：每一步的新位置都等于起点加位移，不累积误差
  let page = { x: 30, y: 20 };
  for (const step of [{ x: 5, y: 0 }, { x: 400, y: 30 }, { x: 900, y: -260 }, { x: 3, y: 1 }]) {
    const next = { x: page.x + step.x, y: page.y + step.y };
    const o = follow(start, { x: 30, y: 20 }, next);
    expect(o).toEqual({ x: start.x + next.x - 30, y: start.y + next.y - 20 });
    page = next;
  }
  // 松在右屏中部：留在右屏、不贴边、尺寸复原
  const d = settle({ x: 2400, y: 300, ...PILL }, { x: 2440, y: 320 }, BOTH);
  expect(d.edge).toBeUndefined();
  expect(d.rect).toEqual({ x: 2400, y: 300, ...PILL });
});

test("靠近或拖出边缘即贴边，收成细条", () => {
  // 右屏的右边是桌面外沿：磁吸范围里松手即贴
  const right = settle({ x: 3360 - PILL.w - MAGNET + 2, y: 400, ...PILL }, { x: 3330, y: 420 }, BOTH);
  expect(right.edge).toBe("right");
  expect(right.rect).toEqual({ x: 3360 - TAB.thick, y: 420 - TAB.long / 2, w: TAB.thick, h: TAB.long });
  // 左屏的右边与右屏相接：不吸、不贴
  expect(settle({ x: 1440 - PILL.w - 2, y: 400, ...PILL }, { x: 1400, y: 420 }, BOTH).edge).toBeUndefined();
  // 拖出右屏的下边：按指针所在的右屏贴底
  const bottom = settle({ x: 2000, y: 850, ...PILL }, { x: 2040, y: 870 }, BOTH);
  expect(bottom.edge).toBe("bottom");
  expect(bottom.rect.y).toBe(-180 + 1040 - TAB.thick);
  // 顶边按可见区（菜单栏以下）
  expect(settle({ x: 300, y: 30, ...PILL }, { x: 320, y: 40 }, BOTH).rect.y).toBe(25);
  // 离边远一点就不贴
  expect(settle({ x: 300, y: 25 + MAGNET + 1, ...PILL }, { x: 320, y: 70 }, BOTH).edge).toBeUndefined();
});

test("磁吸：离外沿越近吸得越多，连续、单调，离开即还原；范围外零偏差", () => {
  const v = RETINA.visible;
  let lastGap = Infinity,
    lastE = -1,
    lastShown: { x: number; w: number } | null = null;
  // 从离左边 40pt 一点点挪到贴着左边
  for (let gap = 40; gap >= -10; gap -= 0.5) {
    const free = { x: v.x + gap, y: 400, ...PILL };
    const pointer = { x: free.x + 20, y: 420 };
    const pull = pullOf(free, pointer, BOTH);
    const shown = pulled(free, pull, pointer, BOTH);
    if (gap >= MAGNET) {
      expect(pull).toBe(null);
      expect(shown).toEqual(free); // 范围外完全跟手
      continue;
    }
    expect(pull!.edge).toBe("left");
    expect(pull!.e).toBeGreaterThanOrEqual(lastE); // 越近吸得越多
    const shownGap = shown.x - v.x;
    expect(shownGap).toBeLessThanOrEqual(Math.max(gap, 0) + 1e-9); // 只往边上吸，不往外推
    expect(shownGap).toBeLessThanOrEqual(lastGap + 1e-9);
    if (lastShown) {
      expect(Math.abs(shown.x - lastShown.x)).toBeLessThan(3); // 半个点一步：没有跳变
      expect(Math.abs(shown.w - lastShown.w)).toBeLessThan(3);
    }
    // 偏差有界：中心离完全跟手的位置不超过磁吸距离
    const c = center(shown),
      f = center(free);
    expect(Math.hypot(c.x - f.x, c.y - f.y)).toBeLessThanOrEqual(MAGNET);
    lastE = pull!.e;
    lastGap = shownGap;
    lastShown = shown;
  }
  // 贴到边上时就是细条
  const at = { x: v.x - 4, y: 400, ...PILL };
  const tab = pulled(at, pullOf(at, { x: v.x + 10, y: 420 }, BOTH), { x: v.x + 10, y: 420 }, BOTH);
  expect(tab).toMatchObject({ x: v.x, w: TAB.thick, h: TAB.long });
});

test("磁吸：角上贴在离得更近的那条边，对角线上有滞后不来回跳；两屏相接的边不吸", () => {
  const v = PLAIN.visible; // 右屏的右上角是外沿的角
  const right = v.x + v.w,
    top = v.y;
  // 离右边 5、离上边 10：贴右边，推到角上
  const a = { x: right - PILL.w - 5, y: top + 10, ...PILL };
  const pa = pullOf(a, center(a), BOTH)!;
  expect(pa.edge).toBe("right");
  expect(pa.corner).toBe("top");
  expect(settle(a, center(a), BOTH)).toMatchObject({ edge: "right", corner: "top", rect: { x: right - TAB.thick, y: top } });
  // 上边稍近一点（差不到 HYST）：仍按上一步的右边
  const b = { x: right - PILL.w - 9, y: top + 6, ...PILL };
  expect(pullOf(b, center(b), BOTH, "right")!.edge).toBe("right");
  // 上边近得多：换成上边
  const c = { x: right - PILL.w - 20, y: top + 2, ...PILL };
  expect(pullOf(c, center(c), BOTH, "right")!.edge).toBe("top");
  // 两屏相接处：左屏的右边、右屏的左边都不吸
  const seam = { x: 1440 - PILL.w - 2, y: 400, ...PILL };
  expect(pullOf(seam, center(seam), BOTH)).toBe(null);
  const seam2 = { x: 1442, y: 400, ...PILL };
  expect(pullOf(seam2, center(seam2), BOTH)).toBe(null);
});

test("从细条拉回：整颗把手出现在细条旁，不出屏", () => {
  const tab = { edge: "left" as const, rect: { x: 0, y: 870, w: TAB.thick, h: TAB.long } };
  const back = unsnap(tab, BOTH, 28);
  expect(back.edge).toBeUndefined();
  expect(back.rect.x).toBe(28);
  expect(back.rect.y + back.rect.h).toBeLessThanOrEqual(900 - 28);
});

test("输入框贴着目标，屏幕边缘处夹回来", () => {
  const v = RETINA.visible;
  const size = { w: 340, h: 86 };
  // 普通按钮：在下方 10pt，左缘对齐
  expect(anchorNear({ x: 200, y: 300, w: 120, h: 32 }, size, v)).toMatchObject({ x: 200, y: 342 });
  // 右下角的小按钮：下方放不下就去上方，右边夹在屏内
  const corner = anchorNear({ x: 1380, y: 850, w: 50, h: 40 }, size, v);
  expect(corner.y + size.h).toBeLessThanOrEqual(850);
  expect(corner.x + size.w).toBeLessThanOrEqual(1440 - 12);
  // 几乎整屏的框：上下都放不下，放进框里靠右下角
  const big = anchorNear({ x: 0, y: 25, w: 1440, h: 875 }, size, v);
  expect(big).toMatchObject({ x: 1440 - 16 - 340, y: 900 - 12 - 16 - 86 });
  // 框在屏中间、很宽：照样贴着下边外侧，不跑到屏幕角上
  const wide = anchorNear({ x: 100, y: 200, w: 1200, h: 300 }, size, v);
  expect(wide).toMatchObject({ x: 100, y: 510 });
  // 按最高时的高度选边：下面放得下一行、放不下八行，就一开始放上面，长高时不换边
  const low = { x: 300, y: 600, w: 200, h: 100 };
  expect(anchorNear(low, size, v).y).toBe(710);
  const tall = { w: 340, h: 200 };
  expect(anchorNear(low, size, v, 260).y).toBe(600 - 10 - 86);
  expect(anchorNear(low, tall, v, 260).y).toBe(600 - 10 - 200);
});

test("输入框越打越高：始终在同一边，位置不跳", () => {
  const v = RETINA.visible;
  // 整扇窗口当目标，上下都放不下八行，下面放得下一行（实机：字多了就跳到框里右下角）
  const win = { x: 260, y: 60, w: 1190, h: 700 };
  const room = 86 + 160;
  let was: { x: number; y: number } | undefined;
  for (let h = 86; h <= room; h += 20) {
    const at = anchorNear(win, { w: 340, h }, v, room, 86);
    expect(at.x).toBe(260);
    if (was) expect(Math.abs(at.y - was.y)).toBeLessThanOrEqual(20);
    expect(at.y + h).toBeGreaterThan(win.y + win.h); // 底边一直在窗口下面：没进框里
    was = at;
  }
});

test("元素名小签：上方优先，占满屏的窗口贴在里面，不落到程序坞下", () => {
  const v = RETINA.visible; // y 25..900
  const size = { w: 300, h: 24 };
  expect(chipAt({ x: 200, y: 300, w: 120, h: 32 }, size, v)).toEqual({ x: 200, y: 270 });
  // 顶在菜单栏下的小按钮：放下方
  expect(chipAt({ x: 200, y: 30, w: 120, h: 32 }, size, v)).toEqual({ x: 200, y: 68 });
  // 铺满可见区的窗口：贴在里面左上角，不去屏幕底边
  expect(chipAt({ x: 0, y: 25, w: 1440, h: 875 }, size, v)).toEqual({ x: 6, y: 31 });
  // 靠右的目标：右缘夹回屏内
  expect(chipAt({ x: 1400, y: 300, w: 30, h: 20 }, size, v).x).toBe(1440 - 6 - 300);
});

test("面板先放把手右边，放不下放左边", () => {
  const v = RETINA.visible;
  expect(beside({ x: 100, y: 100, ...PILL }, { w: 360, h: 480 }, v).x).toBe(100 + PILL.w + 10);
  expect(beside({ x: 1300, y: 100, ...PILL }, { w: 360, h: 480 }, v).x).toBe(1300 - 10 - 360);
});

test("手势提示让开正在选的东西：落在底边一带就挪到顶边，碰到两头（整扇窗）留在底边", () => {
  const v = { x: 0, y: 33, w: 1728, h: 1021 };
  expect(hintOnTop(v, [], 100)).toBe(false);
  expect(hintOnTop(v, [{ x: 600, y: 400, w: 200, h: 40 }], 100)).toBe(false);
  expect(hintOnTop(v, [{ x: 600, y: 1000, w: 200, h: 40 }], 100)).toBe(true);
  expect(hintOnTop(v, [undefined, { x: 100, y: 700, w: 900, h: 300 }], 100)).toBe(true);
  expect(hintOnTop(v, [{ x: 0, y: 33, w: 1728, h: 1021 }], 100)).toBe(false);
});

test("展开朝向带滞后：右边放不下才朝左；之前朝左的，要右边多空出 HOP_HYST 才回到朝右", () => {
  const v = { x: 0, y: 25, w: 1920, h: 1000 };
  const fits = v.x + v.w - MARGIN - OPEN.w; // 朝右恰好放得下的位置
  const at = (x: number) => ({ x, y: 400, ...PILL });
  expect(sideOf(at(fits), v)).toBe("right");
  expect(sideOf(at(fits + 1), v)).toBe("left");
  expect(sideOf(at(fits + 1), v, "right")).toBe("left"); // 放不下就换，不拖延
  expect(sideOf(at(fits - 1), v, "left")).toBe("left"); // 在滞后带里：留在朝左
  expect(sideOf(at(fits - HOP_HYST + 1), v, "left")).toBe("left");
  expect(sideOf(at(fits - HOP_HYST), v, "left")).toBe("right");
  // 在分界两侧来回抖 ±10pt：只换一次
  let side = sideOf(at(fits - 60), v);
  let flips = 0;
  for (let i = 0; i < 40; i++) {
    const next = sideOf(at(fits + (i % 2 ? 10 : -10)), v, side);
    if (next !== side) flips++;
    side = next;
  }
  expect(flips).toBe(1);
});
