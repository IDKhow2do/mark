/**
 * [INPUT]: 依赖 nsh/test、pick 的悬停、system 的 install / asyncOf、os.mock.ts 的假屏幕（正中是「立即购买」）。
 * [OUTPUT]: 验证悬停读屏同一时刻至多一个在途；回来时指针已走远的结果丢掉，改问最新位置（最新者胜）；
 *           热区：共边与里外层边上抖 1 秒（±3pt）高亮至多换一次，贴边进里层要停够 M.dwell，调粗的粒度小幅移动不丢；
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
