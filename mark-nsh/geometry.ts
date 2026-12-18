/**
 * [INPUT]: 依赖 os.ts 的 Point、Rect 类型。不依赖 NSH，可在任何引擎里单测。
 * [OUTPUT]: 提供 Screen、Edge、Dock、Side、HANDLE / SLOT（把手内部排布）、PILL（收起）、OPEN（展开）、TIP_ROOM、TAB、MAGNET / HYST、Pull，
 *           以及 screenAt、follow、pullOf / tabRect / pulled（拖动中的磁吸与变形，只认桌面外沿）、settle、unsnap、openSide、sideOf / HOP_HYST（带滞后的展开朝向）、openRect、tipBelow、dropAt、
 *           composerAnchor、anchorNear、beside、chipAt、hintOnTop（手势提示让开正在选的东西）、clampRect、toLocal、union 等纯几何函数。
 * [POS]: mark-nsh 的坐标与摆放规则。所有输入输出都是全局逻辑点，跨屏、跨缩放都同一套。
 *        dock.ts 用它决定把手落点，Stage / Library 用它摆放输入框与面板。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { M } from "./design";
import type { Point, Rect } from "./os";

// 一块显示器：frame 是整屏，visible 去掉菜单栏与任务栏。scale 只作记录，几何一律用逻辑点
export type Screen = { id: string; frame: Rect; visible: Rect; scale: number };
export type Edge = "left" | "right" | "top" | "bottom";
// 把手的落点：没有 edge 时是浮着的整颗把手，有 edge 时是贴边的细条；corner 为细条同时碰到的另一面墙（角上）
// side：浮着时展开朝向（带滞后，见 sideOf）；没有时按 openSide 现算
export type Dock = { rect: Rect; edge?: Edge; corner?: Edge; side?: Side };
// 展开朝哪一侧：抓手一端不动，按钮往另一侧长出来
export type Side = "left" | "right";

// ---- 尺寸（pt）。把手是唯一常驻的东西：收起时一颗小胶囊，悬停时朝有空的一侧展开，贴边后收成细条 ----
// 把手内部的排布：抓手一端留 padStart，另一端留 padEnd；按钮分两组，组间一道分隔线（左右各留一点）；
// 末尾紧跟一个窄的下拉箭头 review（审阅当前组）
export const HANDLE = { padStart: 10, grip: 6, gripGap: 7, button: 30, gap: 2, sep: 13, review: 24, padEnd: 5, groups: [3, 4] } as const;
// 每个按钮中心离抓手那一端的距离（按排布顺序）；展开时的总宽由它推出
function slots(): number[] {
  const h = HANDLE;
  const centers: number[] = [];
  let x = h.padStart + h.grip + h.gripGap;
  h.groups.forEach((n, g) => {
    if (g > 0) x += h.sep;
    for (let i = 0; i < n; i++) {
      if (i > 0) x += h.gap;
      centers.push(x + h.button / 2);
      x += h.button;
    }
  });
  x += h.gap;
  centers.push(x + h.review / 2);
  x += h.review;
  centers.push(x + h.padEnd); // 末尾：总宽
  return centers;
}
const SLOTS = slots();
export const SLOT = SLOTS.slice(0, -1); // 标注、文字、截图 | 交出去、新建组、历史、撤销、审阅
export const PILL = { w: HANDLE.padStart + HANDLE.grip + HANDLE.gripGap + HANDLE.button + HANDLE.padEnd, h: 40 };
export const OPEN = { w: SLOTS[SLOTS.length - 1]!, h: PILL.h };
export const TIP_ROOM = 36; // 把手旁给提示留的高度（提示 24 + 间隙 + 阴影）
export const TAB = { thick: 10, long: 52 };
// 磁吸距离：拖动中离桌面外沿不到它就开始被吸过去、变成细条，松手即贴边（设计变量 state-dock-magnet）
export const MAGNET = M.magnet;
export const MARGIN = 12; // 浮层离屏幕边缘的最小留白
export const MOVE = 4; // 按下后移动超过它才算拖动，否则是点击

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
export const contains = (r: Rect, p: Point) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h;
export const center = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
export const toLocal = (r: Rect, s: Screen): Rect => ({ ...r, x: r.x - s.frame.x, y: r.y - s.frame.y });
export const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
export const union = (a: Point, b: Point): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
});
export const same = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
// 四边各向外扩 dx、dy
export const grow = (r: Rect, dx: number, dy = dx): Rect => ({ x: r.x - dx, y: r.y - dy, w: r.w + 2 * dx, h: r.h + 2 * dy });
// 盖住一组矩形的最小矩形；空组为 null
export function bound(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((r) => r.x)),
    y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

// 把 r 整个放进 bounds；放不下时贴左上
export function clampRect(r: Rect, bounds: Rect, margin = 0): Rect {
  return {
    ...r,
    x: clamp(r.x, bounds.x + margin, bounds.x + bounds.w - r.w - margin),
    y: clamp(r.y, bounds.y + margin, bounds.y + bounds.h - r.h - margin),
  };
}

// 点所在的显示器；落在屏幕缝隙里时取最近的一块
export function screenAt(screens: Screen[], p: Point): Screen {
  const hit = screens.find((s) => contains(s.frame, p));
  if (hit) return hit;
  const gap = (s: Screen) => {
    const c = clampRect({ ...p, w: 0, h: 0 }, s.frame);
    return Math.hypot(c.x - p.x, c.y - p.y);
  };
  return [...screens].sort((a, b) => gap(a) - gap(b))[0]!;
}

// ---- 拖动 ----
// 新位置 = 起点 + 指针在同一坐标系里走过的距离。把手窗口在手指按下期间不动，
// 所以 from / to 都在按下那一刻的窗口坐标里，不受窗口移动、异步 setBounds 或换屏影响。
export const follow = (origin: Point, from: Point, to: Point): Point => ({
  x: origin.x + to.x - from.x,
  y: origin.y + to.y - from.y,
});

// ---- 磁吸：拖动中离桌面外沿不到 MAGNET 就被吸过去，并一点点变成贴边的细条 ----
// 只认桌面的外沿（按可见区，菜单栏与程序坞之内）：两块屏相接的那条边不吸。一切都是距离的连续函数，
// 没有一跳就变的门槛：e = smooth(1 - 距离 / MAGNET)，0 为不吸（完全跟手），1 为已是细条。
// 离两条边都近（角落）时贴在角上，沿离得更近的那条边；哪条边算数有 HYST 的滞后，对角线上不来回跳
export const HYST = 6;
export type Pull = { edge: Edge; e: number; corner?: Edge; ec: number };
const smooth = (t: number) => {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const across = (e: Edge) => (e === "left" || e === "right" ? "x" : "y");
// 这条边外面紧挨着别的屏（指针所在那一段）：不是外沿
function shared(s: Screen, screens: Screen[], edge: Edge, at: Point): boolean {
  const f = s.frame;
  const p =
    edge === "left"
      ? { x: f.x - 1, y: at.y }
      : edge === "right"
        ? { x: f.x + f.w + 1, y: at.y }
        : edge === "top"
          ? { x: at.x, y: f.y - 1 }
          : { x: at.x, y: f.y + f.h + 1 };
  return screens.some((o) => o !== s && contains(o.frame, p));
}
// 一块屏的各条外沿与 rect 到它的距离（拖出去为负）
function gapsOf(rect: Rect, s: Screen, screens: Screen[]): [Edge, number][] {
  const v = s.visible;
  const c = center(rect);
  const all: [Edge, number][] = [
    ["left", rect.x - v.x],
    ["right", v.x + v.w - rect.x - rect.w],
    ["top", rect.y - v.y],
    ["bottom", v.y + v.h - rect.y - rect.h],
  ];
  return all.filter(([edge]) => !shared(s, screens, edge, c));
}
// 拖到 free（完全跟手时的位置）时被哪条边吸、吸到几成。prev 为上一步吸着的边（滞后用）
export function pullOf(free: Rect, pointer: Point, screens: Screen[], prev?: Edge): Pull | null {
  const s = screenAt(screens, pointer);
  const near = gapsOf(free, s, screens)
    .filter(([, gap]) => gap < MAGNET)
    .sort((a, b) => a[1] - b[1]);
  if (!near.length) return null;
  const kept = prev && near.find(([e]) => e === prev);
  const [edge, gap] = kept && kept[1] <= near[0]![1] + HYST ? kept : near[0]!;
  const other = near.find(([e]) => across(e) !== across(edge));
  const e = smooth(1 - Math.max(gap, 0) / MAGNET);
  return other ? { edge, e, corner: other[0], ec: smooth(1 - Math.max(other[1], 0) / MAGNET) } : { edge, e, ec: 0 };
}
// 贴在 edge 上的细条：沿边居中对着 rect；在角上（corner）时推到那一头
export function tabRect(edge: Edge, rect: Rect, v: Rect, corner?: Edge): Rect {
  const c = center(rect);
  if (across(edge) === "x") {
    const y = corner === "top" ? v.y : corner === "bottom" ? v.y + v.h - TAB.long : clamp(c.y - TAB.long / 2, v.y, v.y + v.h - TAB.long);
    return { x: edge === "left" ? v.x : v.x + v.w - TAB.thick, y, w: TAB.thick, h: TAB.long };
  }
  const x = corner === "left" ? v.x : corner === "right" ? v.x + v.w - TAB.long : clamp(c.x - TAB.long / 2, v.x, v.x + v.w - TAB.long);
  return { x, y: edge === "top" ? v.y : v.y + v.h - TAB.thick, w: TAB.long, h: TAB.thick };
}
// 画出来的位置与大小：从 free 按 e 插到细条；角上那条轴按 ec 插过去。e = 0 时就是 free（零偏差）
export function pulled(free: Rect, pull: Pull | null, pointer: Point, screens: Screen[]): Rect {
  if (!pull) return free;
  const tab = tabRect(pull.edge, free, screenAt(screens, pointer).visible, pull.corner);
  const along = across(pull.edge) === "x" ? "y" : "x";
  const size = across(pull.edge) === "x" ? "h" : "w";
  const out = {
    x: lerp(free.x, tab.x, pull.e),
    y: lerp(free.y, tab.y, pull.e),
    w: lerp(free.w, tab.w, pull.e),
    h: lerp(free.h, tab.h, pull.e),
  };
  // 沿边那条轴：不在角上时随大小变化保持居中；在角上时朝角吸，吸几成看离那条边多近
  const mid = center(free)[along] - out[size] / 2;
  out[along] = pull.corner ? lerp(mid, tab[along], Math.max(pull.ec, 0)) : lerp(mid, tab[along], pull.e);
  return out;
}

// 松手：在磁吸范围里就贴边（角上贴在角上，记下另一面墙），否则整颗留在指针所在的屏幕里
export function settle(rect: Rect, pointer: Point, screens: Screen[], prev?: Edge): Dock {
  const v = screenAt(screens, pointer).visible;
  const pull = pullOf(rect, pointer, screens, prev);
  if (!pull) return { rect: clampRect({ ...rect, w: PILL.w, h: PILL.h }, v) };
  const tab = tabRect(pull.edge, rect, v, pull.corner);
  // 细条碰到另一面墙（角上，或沿边夹到了头）：记下来，那一侧的角也不圆
  const wall: Edge | undefined =
    across(pull.edge) === "x"
      ? tab.y <= v.y ? "top" : tab.y + tab.h >= v.y + v.h ? "bottom" : undefined
      : tab.x <= v.x ? "left" : tab.x + tab.w >= v.x + v.w ? "right" : undefined;
  return { edge: pull.edge, rect: tab, ...(wall ? { corner: wall } : {}) };
}

// 从细条拉回：整颗把手出现在细条旁边，中心对齐细条，离边 inset
export function unsnap(dock: Dock, screens: Screen[], inset = MARGIN): Dock {
  if (!dock.edge) return dock;
  const c = center(dock.rect);
  const v = screenAt(screens, c).visible;
  const x =
    dock.edge === "left" ? v.x + inset : dock.edge === "right" ? v.x + v.w - PILL.w - inset : c.x - PILL.w / 2;
  const y =
    dock.edge === "top" ? v.y + inset : dock.edge === "bottom" ? v.y + v.h - PILL.h - inset : c.y - PILL.h / 2;
  return { rect: clampRect({ x, y, w: PILL.w, h: PILL.h }, v, inset) };
}

// ---- 展开：右边放得下就朝右，否则朝左；提示放在把手下方，底下放不下才放上方 ----
export const openSide = (rect: Rect, visible: Rect): Side =>
  rect.x + OPEN.w <= visible.x + visible.w - MARGIN ? "right" : "left";
// 带滞后的展开朝向：右边放不下就朝左；之前朝左的，要右边多空出 HOP_HYST 才回到朝右。在分界处来回拖不反复换边
// （换边时把手里的笔与抓手要跳一下）。没有 prev 时与 openSide 相同
export const HOP_HYST = M.hop.hysteresis;
export function sideOf(rect: Rect, visible: Rect, prev?: Side): Side {
  if (prev !== "left") return openSide(rect, visible);
  return rect.x + OPEN.w <= visible.x + visible.w - MARGIN - HOP_HYST ? "right" : "left";
}
export const openRect = (rect: Rect, side: Side): Rect =>
  side === "right" ? { x: rect.x, y: rect.y, ...OPEN } : { x: rect.x + rect.w - OPEN.w, y: rect.y, ...OPEN };
export const tipBelow = (rect: Rect, visible: Rect) => rect.y + rect.h + TIP_ROOM <= visible.y + visible.h;

// 审阅下拉：贴着展开的把手，抓手那一端对齐；下方放不下就放上方
export function dropAt(anchor: Rect, size: { w: number; h: number }, side: Side, visible: Rect): Rect & { below: boolean } {
  const gap = 6;
  const below = anchor.y + anchor.h + gap + size.h <= visible.y + visible.h - MARGIN;
  const x = side === "right" ? anchor.x : anchor.x + anchor.w - size.w;
  const y = below ? anchor.y + anchor.h + gap : anchor.y - gap - size.h;
  return { ...clampRect({ x, y, ...size }, visible, MARGIN), below };
}

// 从细条直接拖出时，整颗把手以指针为中心
export const pillAt = (p: Point): Rect => ({ x: p.x - PILL.w / 2, y: p.y - PILL.h / 2, ...PILL });

// ---- 就地输入：贴着框出现，始终留在屏幕内 ----
// 拾取的手势提示默认贴可见区底边。正在选的东西（高亮的元素、拖着的框）落进底边那一带 band、
// 又没碰到顶边那一带时，提示改放顶边，免得挡住它；碰到两头（比如整扇窗）就留在底边
export function hintOnTop(visible: Rect, busy: (Rect | undefined)[], band: number): boolean {
  const bottom = { x: visible.x, y: visible.y + visible.h - band, w: visible.w, h: band };
  const top = { x: visible.x, y: visible.y, w: visible.w, h: band };
  const live = busy.filter((r): r is Rect => !!r);
  return live.some((r) => intersects(r, bottom)) && !live.some((r) => intersects(r, top));
}

// 单击时跟随落点。小按钮避开上下边缘，长列表和整窗只避开指针附近，不能被容器边界推到远处。
// 没有单击位置时沿用框选、文字和移动标注原来的摆放规则。
export function composerAnchor(rect: Rect, click?: Point): Rect {
  if (!click) return rect;
  const top = clamp(rect.y, click.y - 36, click.y);
  const bottom = clamp(rect.y + rect.h, click.y, click.y + 36);
  return { x: click.x, y: top, w: 0, h: bottom - top };
}

// 先放框的下边外侧，左缘对齐框；下面放不下就放上边外侧（底边贴着框，长高时往上长）；
// 上下都放不下（框几乎和屏一样高）就放进框里、靠右下角。选边只看 room（最高时的高度）与 least（一行时的高度），
// 不看现在的高度：打字长高时不换边、不跳。按 room 哪边都放不下时，取 least 放得下且空得多的一边，长高时夹在屏内慢慢挪
export function anchorNear(target: Rect, size: { w: number; h: number }, visible: Rect, room = size.h, least = Math.min(size.h, room)): Point {
  const gap = 10;
  const top = visible.y + MARGIN,
    bottom = visible.y + visible.h - MARGIN;
  const below = bottom - (target.y + target.h + gap);
  const above = target.y - gap - top;
  const side =
    below >= room ? "below" : above >= room ? "above" : Math.max(below, above) >= least ? (below >= above ? "below" : "above") : "inside";
  let x = target.x,
    y: number;
  if (side === "below") y = target.y + target.h + gap;
  else if (side === "above") y = target.y - gap - size.h;
  else {
    const inset = 16;
    x = Math.min(target.x + target.w, visible.x + visible.w) - inset - size.w;
    y = Math.min(target.y + target.h, bottom) - inset - size.h;
  }
  return clampRect({ x, y, ...size }, visible, MARGIN);
}

// 元素名小签：先放目标上方，放不下放下方，都放不下（目标占满可见区）就贴在目标里面的左上角。
// 只看可见区：菜单栏和程序坞挡住的地方不放
export function chipAt(target: Rect, size: { w: number; h: number }, visible: Rect): Point {
  const gap = 6;
  const top = visible.y + gap;
  const bottom = visible.y + visible.h - gap;
  const y =
    target.y - gap - size.h >= top
      ? target.y - gap - size.h
      : target.y + target.h + gap + size.h <= bottom
        ? target.y + target.h + gap
        : Math.max(target.y, visible.y) + gap;
  const x = clamp(target.x, visible.x + gap, visible.x + visible.w - gap - size.w);
  return { x, y };
}

// 面板摆在锚点（把手）旁边：先右后左、再下后上，整块留在可见区内
export function beside(anchor: Rect, size: { w: number; h: number }, visible: Rect): Point {
  const gap = 10;
  const right = anchor.x + anchor.w + gap;
  const left = anchor.x - gap - size.w;
  const roomRight = visible.x + visible.w - MARGIN - right >= size.w;
  const roomLeft = left >= visible.x + MARGIN;
  if (roomRight || roomLeft) {
    const x = roomRight ? right : left;
    return clampRect({ x, y: anchor.y, ...size }, visible, MARGIN);
  }
  const below = anchor.y + anchor.h + gap;
  const y = below + size.h <= visible.y + visible.h - MARGIN ? below : anchor.y - gap - size.h;
  return clampRect({ x: anchor.x, y, ...size }, visible, MARGIN);
}
