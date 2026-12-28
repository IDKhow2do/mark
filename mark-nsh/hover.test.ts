/**
 * [INPUT]: 依赖 nsh/test、pick 的悬停、system 的 install / asyncOf、os.mock.ts 的假屏幕（正中是「立即购买」）。
 * [OUTPUT]: 验证悬停读屏同一时刻至多一个在途；回来时指针已走远或仅退回外层容器的结果丢掉，改问最新位置（最新者胜）；
 *           热区：共边与里外层边上抖 1 秒（±3pt）高亮至多换一次，贴边进里层与退回外层容器都要停够 M.dwell，
 *           快速扫过列表间隙/偶发整窗回落不炸成整窗，重叠元素交替命中不来回闪，调粗的粒度小幅移动不丢；
 *           粒度：外框相同的几级算一级（取最外层），↑↓ 一次跳过它们，小签上的层级至多三级。
 * [POS]: 悬停与系统层之间节流规则、高亮热区规则的单测。读屏回答由测试手动放行，模拟真实系统层的后台线程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, test } from "nsh/test";
import { M } from "./design";
import type { Element, Point, Rect, Target } from "./os";
import { createMockOS } from "./os.mock";
import { chosen, crumbOf, hover, hovered, nextLevel, start, step, stickiness, stop, usefulLevels } from "./pick";
import { asyncOf, install } from "./system";

const BUY = { x: 960, y: 540 }; // 「立即购买」按钮
const NEAR = { x: 970, y: 545 }; // 仍在按钮里
const FAR = { x: 1300, y: 400 }; // 画布空白处

function slowOS() {
  const mock = createMockOS();
  const asked: { p: Point; answer: () => void }[] = [];
  const hitTest = (p: Point) => new Promise<Target>((resolve) => asked.push({ p, answer: () => resolve(mock.hitTest(p)) }));
  install(mock, { ...asyncOf(mock), hitTest });
  return asked;
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test("悬停至多一个读屏在途，指针走远的结果作废，改问最新位置", async () => {
  const asked = slowOS();
  await start();
  hover(BUY);
  hover(NEAR);
  hover(FAR);
  await settle();
  expect(asked.length).toBe(1); // 第一次还没回来，后面的只记下最新位置
  asked[0]!.answer();
  await settle();
  expect(hovered()).toBe(null); // 指针已离开按钮：这次结果作废
  await settle();
  expect(asked.map((a) => a.p)).toEqual([BUY, FAR]); // 中间的 NEAR 被跳过
  asked[1]!.answer();
  await settle();
  expect(chosen()!.label).toBe("画布");
  stop();
});

test("指针仍在结果的元素里时，结果照用", async () => {
  const asked = slowOS();
  await start();
  hover(BUY);
  hover(NEAR);
  await settle();
  asked[0]!.answer();
  await settle();
  expect(chosen()!.label).toBe("立即购买");
  await settle();
  asked[1]!.answer();
  await settle();
  expect(asked.length).toBe(2);
  stop();
});

// ---- 热区：高亮在控件边缘不来回闪 ----
// 假屏幕上「页面」列表（x 420–640）与「画布」（x 640 起）共用一条竖边；y 780 处两边都没有更深的元素。
// 「定价卡片」（x 800–1120，y 430–600）里包着「立即购买」（x 900–1020，y 524–556）
const EDGE_X = 640;
const ROW_Y = 780;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// 每 16ms 一步，在 at 附近沿一个方向抖 ±3pt（确定的伪随机，次次一样），返回高亮换了几次
async function jitter(at: Point, ms = 1000) {
  let seed = 7;
  const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 6 - 3;
  let last = chosen()?.label,
    switches = 0;
  for (let t = 0; t < ms; t += 16) {
    hover({ x: at.x + rand(), y: at.y });
    await wait(16);
    const now = chosen()?.label;
    if (now !== last) switches++;
    last = now;
  }
  return switches;
}

test("热区规则：外扩范围里换邻居不算数，进得够深立刻换，进里层要停够", () => {
  const a = { x: 0, y: 0, w: 100, h: 40 };
  const b = { x: 100, y: 0, w: 100, h: 40 }; // 与 a 共用 x=100 这条边
  const inner = { x: 20, y: 10, w: 30, h: 20 };
  expect(stickiness(a, b, { x: 103, y: 20 })).toBe("keep"); // 越过共边 3pt：还在 a 的热区
  expect(stickiness(a, b, { x: 120, y: 20 })).toBe("now"); // 进到 b 里足够深
  expect(stickiness(a, null, { x: 103, y: 20 })).toBe("keep"); // 读到空：热区里不收
  expect(stickiness(a, null, { x: 300, y: 20 })).toBe("now"); // 走远了才收
  expect(stickiness(a, inner, { x: 22, y: 12 })).toBe("dwell"); // 从外层进里层，贴边：停够再换
  expect(stickiness(inner, a, { x: 18, y: 12 })).toBe("keep"); // 从里层出来 2pt：还在里层的热区
  expect(stickiness(null, a, { x: 1, y: 1 })).toBe("now"); // 原来没有高亮：直接出现
});

test("在两个相邻元素的共边上抖 1 秒（±3pt），高亮至多换一次", async () => {
  install(createMockOS());
  await start();
  hover({ x: EDGE_X - 12, y: ROW_Y });
  await settle();
  expect(chosen()!.label).toBe("页面");
  const switches = await jitter({ x: EDGE_X, y: ROW_Y });
  console.log(`共边抖动 1 秒：高亮换了 ${switches} 次`);
  expect(switches).toBeLessThanOrEqual(1);
  // 真走进画布里就立刻换
  hover({ x: EDGE_X + 40, y: ROW_Y });
  await settle();
  expect(chosen()!.label).toBe("画布");
  stop();
});

test("从卡片进按钮：贴着边要停够才换；在按钮边上抖也至多换一次", async () => {
  install(createMockOS());
  await start();
  hover({ x: 860, y: 540 });
  await settle();
  expect(chosen()!.label).toBe("定价卡片");
  hover({ x: 903, y: 540 }); // 进按钮 3pt
  await settle();
  expect(chosen()!.label).toBe("定价卡片"); // 还没停够
  await wait(M.dwell + 30);
  expect(chosen()!.label).toBe("立即购买"); // 停够了
  const switches = await jitter({ x: 900, y: 540 });
  console.log(`里外层共边抖动 1 秒：高亮换了 ${switches} 次`);
  expect(switches).toBeLessThanOrEqual(1);
  stop();
});

test("Windows 同范围的嵌套容器只占一档，保留原始控件链", () => {
  const node = (w: number) => ({ role: "Group", frame: { x: 10, y: 10, w, h: 32 } });
  const chain = [node(120), node(120.5), node(320), node(320), node(820)];
  expect(usefulLevels(chain, true)).toEqual([1, 3, 4]);
  expect(usefulLevels(chain, false)).toEqual([0, 1, 3, 4]);
  expect(chain.length).toBe(5);
});

test("调粗的粒度在同一元素里小幅移动时保留", async () => {
  install(createMockOS());
  await start();
  hover({ x: 960, y: 540 });
  await settle();
  step(1); // 立即购买 → 定价卡片
  expect(chosen()!.label).toBe("定价卡片");
  for (const p of [{ x: 963, y: 541 }, { x: 958, y: 538 }, { x: 905, y: 530 }]) {
    hover(p);
    await settle();
  }
  await wait(M.dwell + 30);
  expect(chosen()!.label).toBe("定价卡片");
  stop();
});

test("外框相同的几级算一级：↑↓ 一次跳过，小签上的层级至多三级、只写角色名", () => {
  const r = (x: number, w: number): Rect => ({ x, y: 0, w, h: 20 });
  const e = (role: string, frame: Rect): Element => ({ role, label: role, frame });
  // 文字与按钮一样大，内容区铺满窗口
  const chain = [e("AXStaticText", r(10, 40)), e("AXButton", r(10, 40)), e("AXToolbar", r(0, 200)), e("AXScrollArea", r(0, 400)), e("AXWindow", r(0, 400))];
  expect(usefulLevels(chain)).toEqual([1, 2, 4]);
  expect(nextLevel(chain, 0, 1)).toBe(2); // 从最深的文字往外，跳过一样大的按钮
  expect(nextLevel(chain, 2, 1)).toBe(4); // 跳过铺满窗口的内容区，直接到窗口
  expect(nextLevel(chain, 4, -1)).toBe(2);
  expect(nextLevel(chain, 2, -1)).toBe(1); // 往里到按钮（与文字一样大的几级里最外层那个）
  expect(nextLevel(chain, 1, -1)).toBe(null);
  expect(nextLevel(chain, 4, 1)).toBe(null);
  expect(crumbOf(chain, 2)).toEqual({ outer: "窗口", here: "工具栏", inner: "按钮" });
  expect(crumbOf(chain, 4)).toEqual({ outer: null, here: "窗口", inner: "工具栏" });
  expect(crumbOf(chain, 0)).toEqual({ outer: "工具栏", here: "文字", inner: null });
  // 只有一级可换
  expect(usefulLevels([e("AXButton", r(0, 60))])).toEqual([0]);
});

test("热区规则：退回外层容器与重叠兄弟都要停够 M.dwell，避免扫过间隙或重叠抖动时闪爆", () => {
  const outer = { x: 0, y: 0, w: 600, h: 800 };
  const btn = { x: 40, y: 100, w: 300, h: 40 };
  // 离开按钮热区、落进外层容器空白处：停够 M.dwell 才放大，不立刻炸成整块容器
  expect(stickiness(btn, outer, { x: 200, y: 155 })).toBe("dwell");
  // 即使几何上未严格包含（如被滚动区裁切的子项），传入 outer=true 同样走热区/停留规则
  const clipped = { x: 40, y: 780, w: 300, h: 40 };
  expect(stickiness(clipped, outer, { x: 200, y: 790 }, true)).toBe("keep");
  expect(stickiness(clipped, outer, { x: 200, y: 700 }, true)).toBe("dwell");
  // 重叠的非包含兄弟（如 WebView 中叠在一起的 AXGroup 与 AXStaticText）：指针仍在当前热区时不立刻来回跳
  const grp = { x: 1140, y: 777, w: 550, h: 80 };
  const txt = { x: 1122, y: 780, w: 554, h: 74 };
  expect(stickiness(grp, txt, { x: 1350, y: 828 })).toBe("dwell");
  expect(stickiness(txt, grp, { x: 1350, y: 828 })).toBe("dwell");
});

test("快速扫过列表间隙或读屏偶发退回整窗时，高亮只在列表项间平滑切换，不炸成整窗", async () => {
  const mock = createMockOS();
  const base = mock.hitTest({ x: 960, y: 540 });
  const win: Element = { role: "AXWindow", label: "Looper", frame: { x: 0, y: 33, w: 1728, h: 1007 } };
  const scroll: Element = { role: "AXScrollArea", label: "侧栏", frame: { x: 0, y: 85, w: 400, h: 662 } };
  const row1: Element = { role: "AXButton", label: "会话一", frame: { x: 36, y: 173, w: 356, h: 42 } };
  const row2: Element = { role: "AXButton", label: "会话二", frame: { x: 36, y: 235, w: 356, h: 42 } }; // 中间 20pt 间隙
  const wrap = (chain: Element[]): Target => ({ ...base, window: { title: "Looper", frame: win.frame }, chain });
  let call = 0;
  const hitTest = async (p: Point): Promise<Target> => {
    call++;
    // 每第 3 次模拟目标应用主线程忙导致的偶发整窗回落
    if (call % 3 === 0) return wrap([win]);
    if (p.y >= 173 && p.y < 215) return wrap([row1, scroll, win]);
    if (p.y >= 235 && p.y < 277) return wrap([row2, scroll, win]);
    return wrap([scroll, win]);
  };
  install(mock, { ...asyncOf(mock), hitTest });
  await start();
  const seen: string[] = [];
  // 每 16ms 向下扫 10pt：穿过 row1 → 20pt 间隙（含偶发 AXWindow 回落）→ row2
  for (let y = 185; y <= 265; y += 10) {
    hover({ x: 200, y });
    await wait(16);
    const label = chosen()?.label;
    if (label && seen[seen.length - 1] !== label) seen.push(label);
  }
  expect(seen).toEqual(["会话一", "会话二"]);
  // 真正停在空白滚动区够 M.dwell 后，仍能正常选中外层滚动区
  hover({ x: 200, y: 400 });
  await wait(M.dwell + 30);
  expect(chosen()?.label).toBe("侧栏");
  stop();
});

test("在途读屏回落到外层容器且指针已在移动时，结果作废不闪出整窗", async () => {
  const mock = createMockOS();
  const base = mock.hitTest({ x: 960, y: 540 });
  const win: Element = { role: "AXWindow", label: "Looper", frame: { x: 0, y: 33, w: 1728, h: 1007 } };
  const row1: Element = { role: "AXButton", label: "会话一", frame: { x: 36, y: 173, w: 356, h: 42 } };
  const row2: Element = { role: "AXButton", label: "会话二", frame: { x: 36, y: 235, w: 356, h: 42 } };
  const wrap = (chain: Element[]): Target => ({ ...base, window: { title: "Looper", frame: win.frame }, chain });
  const pending: { p: Point; answer: (t: Target) => void }[] = [];
  const hitTest = (p: Point) => new Promise<Target>((resolve) => pending.push({ p, answer: resolve }));
  install(mock, { ...asyncOf(mock), hitTest });
  await start();

  hover({ x: 200, y: 190 });
  await settle();
  pending[0]!.answer(wrap([row1, win]));
  await settle();
  expect(chosen()?.label).toBe("会话一");

  // 指针移到 row2，但第一个在途请求回落成了 AXWindow，同时又有更新的指针位置排队
  hover({ x: 200, y: 250 });
  await settle();
  hover({ x: 205, y: 255 });
  pending[1]!.answer(wrap([win]));
  await settle();
  // 在途的外层整窗结果被丢弃，没有把高亮变成整窗（也没有启动整窗 dwell）
  expect(chosen()?.label).toBe("会话一");
  pending[2]!.answer(wrap([row2, win]));
  await settle();
  expect(chosen()?.label).toBe("会话二");
  stop();
});

test("重叠元素高频交替命中时，高亮保持稳定不来回抽风", async () => {
  const mock = createMockOS();
  const base = mock.hitTest({ x: 960, y: 540 });
  const win: Element = { role: "AXWindow", label: "Looper", frame: { x: 0, y: 33, w: 1728, h: 1007 } };
  const grp: Element = { role: "AXGroup", label: "卡片层", frame: { x: 1140, y: 777, w: 550, h: 80 } };
  const txt: Element = { role: "AXStaticText", label: "正文段", frame: { x: 1122, y: 780, w: 554, h: 74 } };
  const wrap = (chain: Element[]): Target => ({ ...base, window: { title: "Looper", frame: win.frame }, chain });
  let flip = false;
  const hitTest = async (): Promise<Target> => wrap([(flip = !flip) ? grp : txt, win]);
  install(mock, { ...asyncOf(mock), hitTest });
  await start();

  hover({ x: 1350, y: 828 });
  await settle();
  const initial = chosen()?.label;
  expect(initial).toBe("卡片层");
  let switches = 0;
  let last = initial;
  // 连续 20 帧每 16ms 交替返回两个重叠元素：dwell 计时器不断被打断，零跳变
  for (let i = 0; i < 20; i++) {
    hover({ x: 1350 + (i % 2), y: 828 });
    await wait(16);
    const now = chosen()?.label;
    if (now !== last) switches++;
    last = now;
  }
  expect(switches).toBe(0);
  stop();
});
