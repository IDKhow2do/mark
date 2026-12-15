/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身系统层，无头 1920×1080 一块屏，预置两个项目）。
 * [OUTPUT]: 验证把手悬停即展开、离开稍等才收起（回来就不收）、朝有空的一侧展开且抓手那端不动、
 *           件数角标随展开挪到「交出去」、件数 1 / 9 / 13 / 99 / 120 时角标一行（120 写 99+）、只往外长不压图标，
 *           自绘提示要停一会儿才出且带快捷键、把手上没有系统菜单。
 * [POS]: 把手第二版的端到端回归。拖动与贴边在 drag.test.tsx，各按钮的动作在 pick / library 测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const PILL = { w: 58, h: 40 };
const OPEN = { w: 287, h: 40 };
const LINGER = 280; // design/tokens.json 的 duration-linger
const TIP = 400; // duration-tooltip
const SURFACE = "surface-0000000000000001";

async function mark() {
  const app = await open("./Preview.tsx", { platform: "macos" });
  await app.waitFor("handle");
  await app.wait(300);
  return app;
}
const global = (app: App, id: string) => {
  const o = app.window("handle").state()!.bounds.origin,
    l = app.layout(id)!;
  return { x: o.x + l.x, y: o.y + l.y, w: l.width, h: l.height };
};
// 把手拖到某处（相对现在的位置）
async function dragBy(app: App, by: { x: number; y: number }) {
  await app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: "handle", position: { x: 12, y: 20 } },
        { type: "move", position: { x: 12 + by.x / 2, y: 20 + by.y / 2 } },
        { type: "move", position: { x: 12 + by.x, y: 20 + by.y } },
        { type: "up" },
      ],
    },
  ]);
  await app.wait(400);
}

test("悬停展开，离开稍等再收起；回来得快就不收", async () => {
  const app = await mark();
  expect(app.layout("handle")!.width).toBe(PILL.w);
  expect(app.shows("undo")).toBe(false); // 收起时只有抓手、标注与件数
  expect(app.shows("count")).toBe(true);
  await app.hover("handle");
  await app.waitFor("undo");
  await app.waitUntil(() => app.layout("handle")!.width === OPEN.w);
  for (const id of ["pick", "textToggle", "snip", "handoff", "newGroup", "history", "undo"]) expect(app.shows(id)).toBe(true);
  // 离开去拾取层：linger 之内回来，不收
  await app.press("pick");
  await app.hover(SURFACE);
  await app.wait(LINGER / 2);
  await app.hover("handle");
  await app.wait(LINGER);
  expect(app.shows("undo")).toBe(true);
  // 真离开：过了 linger 收起
  await app.hover(SURFACE);
  await app.wait(LINGER + 200);
  expect(app.shows("undo")).toBe(false);
  await app.waitUntil(() => app.layout("handle")!.width === PILL.w);
});

test("朝有空的一侧展开，抓手那端钉住不动；件数角标挪到「交出去」上", async () => {
  const app = await mark();
  // 屏幕上方正中：朝右展开，左端不动
  const idle = global(app, "handle");
  const countIdle = global(app, "count");
  await app.hover("handle");
  await app.waitFor("undo");
  await app.waitUntil(() => app.layout("handle")!.width === OPEN.w);
  const opened = global(app, "handle");
  expect(opened.x).toBe(idle.x);
  expect(global(app, "count").x).toBeGreaterThan(countIdle.x + 50); // 角标在交出去上
  const handoff = global(app, "handoff");
  expect(global(app, "count").x).toBeGreaterThan(handoff.x);
  // 挪到右边缘附近：朝左展开，右端（抓手）不动，按钮顺序镜像
  await app.hover(SURFACE).catch(() => undefined);
  await app.wait(LINGER + 200);
  await dragBy(app, { x: 1920 - 60 - PILL.w - idle.x, y: 300 });
  const right = global(app, "handle");
  expect(right.x + right.w).toBe(1920 - 60);
  // 刚拖完落定：指针在把手上挪一下、停够 linger 才展开
  await app.hover("handle");
  await app.hover("pick");
  await app.waitFor("undo");
  await app.waitUntil(() => app.layout("handle")!.width === OPEN.w);
  const left = global(app, "handle");
  expect(left.x + left.w).toBe(1920 - 60);
  expect(left.x).toBe(1920 - 60 - OPEN.w);
  expect(global(app, "undo").x).toBeLessThan(global(app, "pick").x); // 撤销在最左
});

test("提示要停一会儿才出，写着快捷键；按下即收。把手上没有系统菜单", async () => {
  const app = await mark();
  await app.hover("handle");
  await app.hover("pick");
  await app.wait(TIP / 4);
  expect(app.shows("tip")).toBe(false);
  await app.wait(TIP);
  await app.waitFor("tip");
  expect(app.texts()).toContain("标注");
  expect(app.texts()).toContain("⌥⌘M");
  // 提示在把手下方，不出窗口
  const tip = global(app, "tip");
  expect(tip.y).toBeGreaterThan(global(app, "handle").y + PILL.h);
  await app.hover("undo");
  await app.wait(TIP + 100);
  await app.waitFor("text:撤销 · 这次还没记下");
  await app.press("history");
  expect(app.shows("tip")).toBe(false);
  expect(app.menu()).toBeNull();
});

// 件数角标：几位数都一行（120 写 99+）、高不变、左边缘钉在图标右边缘往外长，收起时压在标注上、展开时压在交出去上
test("件数角标：1、9、13、99、120 都一行，只往外长，不压图标", async () => {
  const ICON = 17; // design.tsx 的 Z.icon
  const BADGE = 16; // Z.badge
  for (const [n, shown] of [
    [1, "1"],
    [9, "9"],
    [13, "13"],
    [99, "99"],
    [120, "99+"],
  ] as const) {
    const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.seed": "none", "preview.items": String(n) } });
    await app.waitFor("count");
    await app.wait(300);
    const check = (button: string) => {
      const badge = global(app, "count"),
        text = app.layout("count-n")!,
        icon = global(app, button);
      expect(app.texts()).toContain(shown);
      expect(badge.h).toBe(BADGE); // 一行：高不变
      expect(text.height).toBeLessThanOrEqual(BADGE); // 字没有折成两行
      expect(text.width).toBeLessThanOrEqual(badge.w);
      expect(badge.w).toBeGreaterThanOrEqual(badge.h); // 至少是圆，多位数横向变长
      expect(badge.x).toBeGreaterThanOrEqual(icon.x + icon.w / 2 + ICON / 2 - 2); // 不压图标（SLOT 推的中心与排布出的按钮差 2pt 内）
    };
    check("pick");
    const wide = global(app, "count").w;
    if (n >= 13) expect(wide).toBeGreaterThan(BADGE);
    await app.hover("handle");
    await app.waitFor("undo");
    await app.waitUntil(() => app.layout("handle")!.width === OPEN.w);
    await app.wait(300);
    check("handoff");
  }
});
