/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身系统层，无头 1920×1080 一块屏）。
 * [OUTPUT]: 验证把手拖动逐帧跟手、按下期间窗口不动（旧版闪跳的根因）、快速大步拖动、贴边起拖、
 *           贴边收成细条、点细条拉回、从细条直接拖出，并输出拖动的逐步误差与处理耗时。
 *           影子的弹性拉伸只走 transform：位置误差仍为 0，每步仍至多一次提交。磁吸范围外零偏差，范围里中心偏差不超过磁吸距离；
 *           不松手拖近边缘影子单调变细成细条、拖回还原；越过展开朝向的分界笔与抓手只跳一次（分界上来回抖不再跳），外框零偏差；展开时直接拖走影子按弹簧收起（有过渡宽度、抓手钉住），落定后不立刻展开。
 * [POS]: 拖动的端到端回归。几何规则本身在 geometry.test.ts。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const PILL = { w: 58, h: 40 }; // 收起的把手
const OPEN = { w: 287, h: 40 }; // 展开的把手：窗口按它留好宽度
const START = { x: 931, y: 28 }; // 首次出现：屏宽 1920 正中，离顶 28
const LAND = 300; // 落定动画 180ms + 移窗余量
const MAGNET = 28; // design/tokens.json 的 state-dock-magnet
const LINGER = 280; // design/tokens.json 的 duration-linger
const SCREEN = { w: 1920, h: 1080 };
// 完全跟手时把手离屏幕四边最近的距离（按整屏；可见区只会更小，所以离整屏够远就一定在磁吸范围外）
const edgeGap = (r: { x: number; y: number; w: number; h: number }) => Math.min(r.x, r.y, SCREEN.w - r.x - r.w, SCREEN.h - r.y - r.h);

// clock：用测试手动拨的时钟，好一帧一帧看动画
async function mark(clock = false) {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.trace": "1" }, ...(clock ? { clock: {} } : {}) });
  await app.waitFor("handle");
  await app.wait(300); // 等启动时恢复位置、导入旧数据这些异步步骤做完
  return app;
}
const origin = (app: App) => app.window("handle").state()!.bounds.origin;
// 把手本身的全局位置：窗口按展开留了宽度（朝左展开时左边留得多），所以看把手，不看窗口
const pill = (app: App) => {
  const o = origin(app),
    h = app.layout("handle")!;
  return { x: o.x + h.x, y: o.y + h.y };
};
const at = (app: App, id: string) => {
  const l = app.layout(id)!;
  return { x: l.x, y: l.y };
};
// 手指按在把手的抓手上，然后按 steps 逐步移动（坐标相对把手左上角），每一步后核对影子
async function dragSteps(app: App, steps: { x: number; y: number }[]) {
  const grab = { x: 12, y: 20 };
  const before = origin(app);
  const rect = at(app, "handle"); // 把手在自己窗口里的位置
  const start = { x: before.x + rect.x, y: before.y + rect.y };
  await app.touch([{ id: 1, actions: [{ type: "down", target: "handle", position: grab }] }]);
  const errors: number[] = [];
  const pulls: number[] = []; // 被边缘吸住的那几步：中心离完全跟手的位置多远
  const commits: number[] = [];
  for (const s of steps) {
    const work = app.workCounts().commits;
    await app.touch([{ id: 1, actions: [{ type: "move", position: { x: grab.x + s.x, y: grab.y + s.y } }] }]);
    commits.push(app.workCounts().commits - work);
    // 按下期间把手窗口一动不动：指针坐标始终在同一个坐标系里
    expect(origin(app)).toEqual(before);
    // 不到 4pt 的移动算手抖，不起拖，也不出影子
    if (!app.layout("ghost") && Math.hypot(s.x, s.y) < 4) continue;
    const g = at(app, "ghost"); // 影子画在全屏的 Stage 上，Stage 原点即屏幕原点
    const free = { x: start.x + s.x, y: start.y + s.y, ...PILL };
    const morph = app.layout("morph");
    if (morph) {
      // 磁吸范围里：偏差是有意的，中心离完全跟手的位置不超过磁吸距离
      expect(edgeGap(free)).toBeLessThan(MAGNET + 40);
      pulls.push(Math.hypot(g.x + morph.width / 2 - (free.x + PILL.w / 2), g.y + morph.height / 2 - (free.y + PILL.h / 2)));
    } else errors.push(Math.hypot(g.x - free.x, g.y - free.y));
    // 离四边都远：一定没被吸，零偏差
    if (edgeGap(free) >= MAGNET + 40) expect(morph).toBeFalsy();
  }
  await app.touch([{ id: 1, actions: [{ type: "up" }] }]);
  await app.wait(LAND);
  return { start, errors, pulls, commits };
}
// hops：这次拖动里换了几次展开朝向。换边那一步把笔与抓手的关键帧交给原生，负载高时可能多一次提交；其余每步至多一次
function report(name: string, r: { errors: number[]; pulls: number[]; commits: number[] }, app: App, hops = 0) {
  const trace = JSON.parse(app.storage()["mark.trace"] ?? "[]") as { cost: number }[];
  const cost = Math.max(...trace.map((s) => s.cost));
  console.log(
    `${name}: ${r.errors.length} 步，最大偏差 ${Math.max(...r.errors).toFixed(2)} pt，` +
      `每步提交 ${Math.max(...r.commits)} 次，单次处理最长 ${cost.toFixed(3)} ms`,
  );
  expect(Math.max(...r.errors)).toBe(0);
  if (r.pulls.length) expect(Math.max(...r.pulls)).toBeLessThanOrEqual(MAGNET);
  expect(r.commits.filter((c) => c > 1).length).toBeLessThanOrEqual(hops);
  expect(Math.max(...r.commits)).toBeLessThanOrEqual(hops ? 2 : 1);
}

test("拖动逐帧跟手：慢拖、快拖都没有跳动，松手后落在指针处", async () => {
  const app = await mark();
  const slow = Array.from({ length: 30 }, (_, i) => ({ x: (i + 1) * 3, y: (i + 1) * 2 }));
  const fast = [{ x: 120, y: 60 }, { x: 700, y: 420 }, { x: 260, y: 900 }, { x: -600, y: 300 }, { x: 400, y: 500 }];
  const r = await dragSteps(app, [...slow, ...fast]);
  report("慢拖 + 快拖", r, app);
  // 松在 (start + 400, start + 500)：离边很远，整颗把手留在那里
  expect(pill(app)).toEqual({ x: r.start.x + 400, y: r.start.y + 500 });
  expect(app.shows("tab")).toBe(false);
});

test("从屏幕边缘附近起拖，同样跟手", async () => {
  const app = await mark();
  // 先放到离右边 30pt（不到贴边距离之外一点）
  await dragSteps(app, [{ x: 1920 - PILL.w - 30 - START.x, y: 300 }]);
  expect(pill(app).x).toBe(1920 - PILL.w - 30);
  // 右边放不下展开的把手：窗口朝左留出展开的宽度，把手本身不动
  expect(origin(app).x).toBe(1920 - PILL.w - 30 - (OPEN.w - PILL.w) - 20);
  const r = await dragSteps(app, [{ x: 2, y: 0 }, { x: 25, y: -3 }, { x: -50, y: 10 }, { x: -320, y: 40 }]);
  report("贴边起拖", r, app);
  expect(pill(app).x).toBe(1920 - PILL.w - 30 - 320);
});

test("拖到边缘收成细条，点一下拉回，从细条也能直接拖出来", async () => {
  const app = await mark();
  await dragSteps(app, [{ x: 600, y: 200 }, { x: 960, y: 300 }]); // 拖过右边
  expect(app.shows("tab")).toBe(true);
  const tab = app.window("handle").state()!.bounds;
  expect(tab.origin.x + tab.size.width).toBe(1920); // 细条贴着右边，窗口不出屏
  // 点细条：整颗把手回到右边内侧
  await app.press("tab");
  await app.wait(LAND);
  expect(app.shows("tab")).toBe(false);
  expect(pill(app).x).toBe(1920 - PILL.w - 28);
  // 再收回去，然后从细条往左拖：把手以指针为中心跟出来
  await dragSteps(app, [{ x: 60, y: 0 }]);
  expect(app.shows("tab")).toBe(true);
  const r = await dragSteps(app, [{ x: -100, y: 0 }, { x: -500, y: 40 }]);
  expect(app.shows("tab")).toBe(false);
  const tabNow = app.window("handle").state()!.bounds;
  expect(r.errors.length).toBe(2);
  expect(tabNow.size.width).toBe(OPEN.w + 40);
});

test("展开时直接拖走：影子按弹簧收起（中间有过渡宽度），抓手钉在指针下；落定后指针还在上面不立刻展开", async () => {
  const app = await mark(true);
  await app.hover("handle");
  await app.waitUntil(() => app.layout("handle")!.width === OPEN.w);
  // 停住时钟：此后只有 runFor 拨动它，收起的弹簧一帧一帧地走
  app.clock!.pause();
  const o = origin(app),
    h = at(app, "handle");
  const start = { x: o.x + h.x, y: o.y + h.y };
  const grab = { x: 12, y: 20 };
  await app.touch([{ id: 1, actions: [{ type: "down", target: "handle", position: grab }] }]);
  await app.touch([{ id: 1, actions: [{ type: "move", position: { x: grab.x + 40, y: grab.y + 60 } }] }]);
  const widths: number[] = [];
  for (let i = 0; i < 30; i++) {
    const g = at(app, "ghost");
    // 抓手那端（朝右展开时是左端）一直钉在指针下：位置零偏差
    expect(g).toEqual({ x: start.x + 40, y: start.y + 60 });
    widths.push(app.layout("ghost-pill")!.width);
    if (widths.at(-1) === PILL.w && i > 2) break;
    await app.clock!.runFor(16);
  }
  app.clock!.resume();
  console.log("收起中的影子宽度：" + widths.map((w) => w.toFixed(0)).join(" "));
  expect(widths[0]).toBeGreaterThan(OPEN.w - 20); // 从展开的样子起收（按下到第一次取样之间已过了一帧）
  expect(widths.some((w) => w > PILL.w + 5 && w < OPEN.w - 5)).toBe(true); // 中间有过渡
  expect(widths.at(-1)).toBe(PILL.w);
  // 收起中照样跟手
  await app.touch([{ id: 1, actions: [{ type: "move", position: { x: grab.x + 70, y: grab.y + 90 } }] }]);
  expect(at(app, "ghost")).toEqual({ x: start.x + 70, y: start.y + 90 });
  await app.touch([{ id: 1, actions: [{ type: "up" }] }]);
  await app.wait(LAND);
  // 指针在落定的把手上：不立刻展开（窗口挪到指针下时系统补的离开、移动都不算）
  await app.hover("handle");
  await app.wait(LINGER / 2);
  expect(app.shows("undo")).toBe(false);
  // 在把手上挪一下（到标注按钮上）再停够 linger：展开（离开再回来也会展开，那条路与平常的悬停相同）
  await app.hover("pick");
  await app.wait(LINGER / 2);
  expect(app.shows("undo")).toBe(false);
  await app.wait(LINGER);
  expect(app.shows("undo")).toBe(true);
});

test("磁吸：不松手拖近右边，影子一点点吸过去变成细条；拖回来还原；角上贴在角上", async () => {
  const app = await mark();
  // 先放到中部偏右：离右边 200
  await dragSteps(app, [{ x: SCREEN.w - PILL.w - 200 - START.x, y: 400 }]);
  const steps = Array.from({ length: 60 }, (_, i) => ({ x: 120 + i * 2, y: 0 }));
  const o = origin(app),
    h = at(app, "handle");
  const grab = { x: 12, y: 20 };
  await app.touch([{ id: 1, actions: [{ type: "down", target: "handle", position: grab }] }]);
  const widths: number[] = [];
  for (const s of steps) {
    await app.touch([{ id: 1, actions: [{ type: "move", position: { x: grab.x + s.x, y: grab.y + s.y } }] }]);
    const m = app.layout("morph");
    widths.push(m ? m.width : PILL.w);
  }
  // 越靠近越细：单调变细，最后是细条
  for (let i = 1; i < widths.length; i++) expect(widths[i]!).toBeLessThanOrEqual(widths[i - 1]! + 1e-6);
  expect(widths.some((w) => w < PILL.w - 5 && w > 10 + 5)).toBe(true);
  expect(widths.at(-1)).toBe(10);
  // 拖回来：还原成胶囊、零偏差
  await app.touch([{ id: 1, actions: [{ type: "move", position: { x: grab.x + 60, y: grab.y } }] }]);
  expect(app.layout("morph")).toBeFalsy();
  expect(at(app, "ghost")).toEqual({ x: o.x + h.x + 60, y: o.y + h.y });
  // 再拖进去松手：贴右边
  await app.touch([{ id: 1, actions: [{ type: "move", position: { x: grab.x + 190, y: grab.y } }] }]);
  await app.touch([{ id: 1, actions: [{ type: "up" }] }]);
  await app.wait(LAND);
  expect(app.shows("tab")).toBe(true);
  const tab = app.window("handle").state()!.bounds;
  expect(tab.origin.x + tab.size.width).toBe(SCREEN.w);
});

test("落定后的安静期：指针离开再回来就展开", async () => {
  // 一窗预览：假桌面上的字可以悬停，指针才有地方「离开」
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.showcase": "1" } });
  await app.waitFor("handle");
  await app.wait(300);
  await app.hover("handle");
  await app.waitFor("undo");
  const grab = { x: 12, y: 20 };
  await app.touch([{ id: 1, actions: [{ type: "down", target: "handle", position: grab }] }]);
  await app.touch([{ id: 1, actions: [{ type: "move", position: { x: grab.x + 40, y: grab.y + 60 } }] }]);
  await app.touch([{ id: 1, actions: [{ type: "up" }] }]);
  await app.wait(LAND);
  await app.hover("handle");
  await app.wait(LINGER / 2);
  expect(app.shows("undo")).toBe(false);
  await app.hover("text:立即购买");
  await app.hover("handle");
  await app.waitFor("undo");
});

test("越过展开朝向的分界：笔与抓手只跳一次，外框照旧零偏差；在分界上来回抖不再跳；拖回去再跳一次", async () => {
  const app = await mark();
  // 朝右展开放得下的最右位置：可见区右沿 1920 - 留白 12 - 展开宽度
  const fits = SCREEN.w - 12 - OPEN.w;
  const y = 400;
  const across = Array.from({ length: 24 }, (_, i) => ({ x: fits - 120 + i * 10 - START.x, y }));
  const jitter = Array.from({ length: 12 }, (_, i) => ({ x: fits + (i % 2 ? 10 : -10) - START.x, y }));
  const r = await dragSteps(app, [...across, ...jitter]);
  report("越过分界并在分界上抖", r, app, 1);
  expect(app.storage()["mark.hops"]).toBe("1");
  // 落定沿用影子的朝向（朝左）：再起拖时从朝左开始，拖回去越过滞后带才换回朝右
  const back = await dragSteps(app, Array.from({ length: 16 }, (_, i) => ({ x: -i * 16, y: 0 })));
  report("拖回去", back, app, 1);
  expect(app.storage()["mark.hops"]).toBe("1"); // 这一次拖动里换了一次边
}, 60_000); // 36 步逐帧量，本机约 26 s，CI 的 macOS 机器更慢：给 60 s

// 无头与真实窗口都能跑：nsh test drag.test.tsx --target macos --filter 真实窗口
test("真实窗口拖动：每一帧的位移都等于指针那一帧的位移，没有跳帧", async () => {
  const app = await mark();
  const before = origin(app);
  // 每帧 10pt 的匀速拖动。往左下拖：真实屏幕上，正在用的 Mark 常停在右上，拖动路径不从它上面经过
  await app.drag("handle", { x: -500, y: 300 });
  const want = { x: before.x - 500, y: before.y + 300 };
  // 真实窗口的位置在停稳后才上报，所以等它到位，而不是固定等多久
  await app.waitUntil(() => origin(app).x === want.x && origin(app).y === want.y, { timeout: 2000 });
  const trace = JSON.parse(app.storage()["mark.trace"] ?? "[]") as { t: number; cost: number; x: number; y: number }[];
  const jumps = trace.slice(1).map((s, i) => Math.hypot(s.x - trace[i]!.x, s.y - trace[i]!.y));
  const gaps = trace.slice(1).map((s, i) => s.t - trace[i]!.t).sort((a, b) => a - b);
  const costs = trace.map((s) => s.cost).sort((a, b) => a - b);
  const mid = (a: number[]) => a[Math.floor(a.length / 2)] ?? 0;
  console.log(
    `真实窗口拖动: ${trace.length} 次移动，相邻位移最大 ${Math.max(...jumps).toFixed(2)} pt，` +
      `事件间隔中位 ${mid(gaps).toFixed(1)} ms / 最长 ${Math.max(...gaps).toFixed(1)} ms，` +
      `处理耗时中位 ${mid(costs).toFixed(3)} ms / 最长 ${Math.max(...costs).toFixed(3)} ms`,
  );
  expect(trace.length).toBeGreaterThan(20);
  expect(Math.max(...jumps)).toBeLessThanOrEqual(Math.hypot(10, 10) + 0.5); // 一帧不超过指针一帧的步长
});
