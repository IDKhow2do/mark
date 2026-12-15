/**
 * [INPUT]: 依赖 geometry 的 follow / settle / pullOf / pulled / unsnap / pillAt / sideOf / openRect / tipBelow，
 *           design 的时长与 spring-soft 参数，NSH 的 displays、reduceMotion、signal、Storage。
 * [OUTPUT]: 提供 PAD、screens / useScreens（预览可换屏）、dock（把手落点）、shapeOf（展开朝向与提示上下）、openOf（展开后的范围）、
 *           ghost / Ghost（拖动中的影子，带速度、收起到几成 fold 与磁吸）、landing / LAND_MS（落定动画）、settled（落定一次加一，带落点的边与速度）、
 *           poppedFrom、hidden、insetOf、frameOf、pressAt、moveTo、releaseAt、cancelPress、popOut、
 *           wasDragged、restoreDock、traceDrags（拖动采样写入 Storage "mark.trace"，换边几次写入 "mark.hops"）。
 * [POS]: 把手的拖动与贴边。核心约束：手指按下期间把手窗口一动不动，指针坐标始终落在按下那一刻的同一个
 *        坐标系里；移动只画在 Stage 的影子上，松手后才一次 setBounds。由此不受异步移窗、换屏或缩放影响。
 *        离桌面外沿不到 MAGNET 时影子被吸过去并逐渐变成细条（geometry 的 pullOf / pulled），松手在这一带即贴边；
 *        其余时候影子与指针零偏差。展开朝向随影子现算（geometry 的 sideOf，带滞后），换边时影子里的笔与抓手跳一下（hop），
 *        落定沿用影子最后的朝向（记进 Dock.side），不再换一次。从展开的把手起拖，影子先是展开的样子，随后按 spring-soft 逐帧收起（fold），抓手那端钉在指针下。
 *        窗口按展开后的大小留好（朝有空的一侧），悬停展开时窗口不动，只在窗口里长出按钮。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { reduceMotion, signal, Storage } from "nsh";
import { M, physics } from "./design";
import { displays } from "nsh/desktop";
import {
  center,
  follow,
  intersects,
  MOVE,
  OPEN,
  openRect,
  PILL,
  pillAt,
  pulled,
  pullOf,
  screenAt,
  settle,
  sideOf,
  tipBelow,
  TIP_ROOM,
  unsnap,
  type Dock,
  type Edge,
  type Pull,
  type Screen,
  type Side,
} from "./geometry";
import type { Point, Rect } from "./os";

export const PAD = 20; // 把手窗口比把手大一圈，留给阴影；这一圈不接指针。贴边那一侧不留，窗口不出屏
const INSET = 28; // 浮着的把手离可见区边缘至少这么远（大于 SNAP，窗口连阴影都在屏内）
const KEY = "mark.dock";
const rectOf = (b: { origin: Point; size: { width: number; height: number } }): Rect => ({
  x: b.origin.x,
  y: b.origin.y,
  w: b.size.width,
  h: b.size.height,
});
// 预览可以换一组假显示器（截图用固定尺寸）；正式运行读 NSH 的 displays()
let fixed: Screen[] | null = null;
export const useScreens = (list: Screen[]) => (fixed = list);
export const screens = (): Screen[] =>
  fixed ??
  displays().map((d) => ({ id: d.id, frame: rectOf(d.bounds), visible: rectOf(d.visibleBounds), scale: d.scaleFactor }));

// 首次出现在主屏可见区顶部正中
function initial(): Dock {
  const all = screens();
  const v = (all.find((s) => s.frame.x === 0 && s.frame.y === 0) ?? all[0])?.visible ?? { x: 0, y: 0, w: 1440, h: 900 };
  return { rect: { x: v.x + v.w / 2 - PILL.w / 2, y: v.y + INSET, ...PILL } };
}
export const dock = signal<Dock>(initial());
// 拖动中的影子：位置之外带指针速度（pt/ms，平滑过），Stage 按速度把影子轻轻拉长。
// open：从展开的把手起拖，影子先是展开的样子，下一帧按 spring-soft 收起（抓手那端钉在指针下，side 为展开朝向）；
// pull：离桌面外沿近时的磁吸（rect 已是吸过、变过形的样子），没有就完全跟手
// fold：从展开的把手起拖时影子收起到几成（0 展开，1 收起）；没有即已收起
export type Ghost = Rect & { vx: number; vy: number; fold?: number; side?: "left" | "right"; pull?: Pull };
export const ghost = signal<Ghost | null>(null);
// 松手后的落定动画：影子从松手处滑到落点（或收成细条），结束后才移窗
export const landing = signal<{ from: Rect; to: Dock } | null>(null);
// 从细条点出来时记下来自哪条边，整颗把手从那一侧滑出
export const poppedFrom = signal<Dock["edge"]>(undefined);
// 每落定一次加一：把手据此晃一下、细条据此压扁一下。只由拖动触发，启动与恢复位置时不动
export const settled = signal<{ n: number; edge?: Edge; vx: number; vy: number }>({ n: 0, vx: 0, vy: 0 });
export const LAND_MS = M.land;
const SETTLE_MS = 48; // 移窗后多留几帧影子，窗口到位前不留空档
export const hidden = () => !!ghost() || !!landing();
// 浮着的把手往哪边展开、提示放上还是放下；细条没有这些
export function shapeOf(d: Dock): { side: Side; below: boolean } | null {
  if (d.edge) return null;
  const v = screenAt(screens(), center(d.rect)).visible;
  return { side: sideOf(d.rect, v, d.side), below: tipBelow(d.rect, v) };
}
// 展开后占的范围（面板贴着它摆，免得压住展开的按钮）
export const openOf = (d: Dock): Rect => (d.edge ? d.rect : openRect(d.rect, shapeOf(d)!.side));
// 收起的把手在窗口里的偏移：贴哪条边，那一侧就不留阴影边；朝左展开时左边先留出展开的宽度，提示那一侧多留一点
export function insetOf(d: Dock) {
  const shape = shapeOf(d);
  if (!shape) return { left: d.edge === "left" ? 0 : PAD, top: d.edge === "top" ? 0 : PAD };
  return { left: PAD + (shape.side === "left" ? OPEN.w - PILL.w : 0), top: shape.below ? PAD : TIP_ROOM };
}
export function frameOf(d: Dock): Rect {
  const { left, top } = insetOf(d);
  if (!shapeOf(d)) {
    const right = d.edge === "right" ? 0 : PAD,
      bottom = d.edge === "bottom" ? 0 : PAD;
    return { x: d.rect.x - left, y: d.rect.y - top, w: d.rect.w + left + right, h: d.rect.h + top + bottom };
  }
  return { x: d.rect.x - left, y: d.rect.y - top, w: OPEN.w + 2 * PAD, h: d.rect.h + PAD + TIP_ROOM };
}

function place(next: Dock) {
  dock.set(next);
  void Storage.setItem(KEY, JSON.stringify(next));
}
export async function restoreDock() {
  const raw = await Storage.getItem(KEY);
  try {
    const saved = raw ? (JSON.parse(raw) as Dock) : null;
    dock.set(saved?.rect && screens().some((s) => intersects(s.visible, saved.rect)) ? saved : initial());
  } catch {
    dock.set(initial()); // 记录坏了就用默认位置
  }
}

// ---- 一次按压：page 是把手窗口里的坐标；open 为按下时把手是否展开；edge 为上一步吸着的边（滞后用） ----
type Press = { page: Point; start: Dock; moved: boolean; open: boolean; edge?: Edge };
let press: Press | null = null;
let dragged = false;
// 速度：每次移动与上一次的位移除以间隔，和旧值平滑。指针停下时影子自己弹回原形（Stage 里的弹簧），这里不另起计时器
let motion = { t: 0, x: 0, y: 0, vx: 0, vy: 0 };
const SMOOTH = 0.4;
const pointerOf = (p: Press, page: Point): Point => {
  const f = frameOf(p.start);
  return { x: f.x + page.x, y: f.y + page.y };
};
function ghostOf(p: Press, page: Point): Rect {
  if (p.start.edge) return pillAt(pointerOf(p, page)); // 从细条拖出：整颗把手跟着指针
  return { ...follow(p.start.rect, p.page, page), ...PILL };
}

// ---- 拖动记录：每次移动的时刻与处理耗时，供测试核对是否跟手 ----
type Sample = { t: number; cost: number; x: number; y: number };
let tracing = false;
let hops = 0; // 这次拖动里换了几次边（每次一跳）
let samples: Sample[] = [];
export const traceDrags = () => (tracing = true);

export function pressAt(page: Point, open = false) {
  if (landing()) return; // 落定动画中不接新的按压
  press = { page, start: dock(), moved: false, open: open && !dock().edge };
  dragged = false;
  samples = [];
  hops = 0;
  motion = { t: performance.now(), x: 0, y: 0, vx: 0, vy: 0 };
}
// 每个指针事件只做一次加减和一次 signal 写入；同一帧的多次写入由 NSH 合并成一次提交
export function moveTo(page: Point) {
  const p = press;
  if (!p) return;
  if (!p.moved && Math.hypot(page.x - p.page.x, page.y - p.page.y) < MOVE) return;
  const t = performance.now();
  p.moved = true;
  const g = ghostOf(p, page);
  const dt = Math.max(t - motion.t, 1);
  const first = !ghost();
  const vx = first ? 0 : motion.vx * (1 - SMOOTH) + ((g.x - motion.x) / dt) * SMOOTH;
  const vy = first ? 0 : motion.vy * (1 - SMOOTH) + ((g.y - motion.y) / dt) * SMOOTH;
  motion = { t, x: g.x, y: g.y, vx, vy };
  // 磁吸：离桌面外沿近就吸过去、变成细条，离开就变回来；都是距离的连续函数
  const pointer = pointerOf(p, page);
  const pull = pullOf(g, pointer, screens(), p.edge) ?? undefined;
  p.edge = pull?.edge;
  const shown = pulled(g, pull ?? null, pointer, screens());
  const was = ghost();
  const fold = first ? (p.open && !reduceMotion() ? 0 : undefined) : was?.fold;
  // 展开朝向跟着影子现算（带滞后）；收起途中不换，免得展开的样子朝另一边甩。换了就是一跳（Pill 里笔与抓手换边）
  const before = first ? shapeOf(p.start)?.side : was?.side;
  const side = fold !== undefined ? before : sideOf(shown, screenAt(screens(), center(shown)).visible, before);
  if (!first && before && side !== before) hops++;
  ghost.set({ ...shown, vx, vy, ...(fold !== undefined ? { fold } : {}), ...(side ? { side } : {}), ...(pull ? { pull } : {}) });
  if (tracing) samples.push({ t, cost: performance.now() - t, x: g.x, y: g.y });
  // 从展开的把手起拖：这一帧画展开的影子，随后逐帧收起（只改 fold，位置照旧跟手）
  if (first && fold !== undefined) {
    folding = { v: 0, t: -1 };
    requestAnimationFrame(foldStep);
  }
}
// ---- 收起的弹簧：按 spring-soft 的刚度、阻尼、质量逐帧积分 fold。宽度不是原生动画属性，
// 所以由 JS 每帧写一次 fold（只在收起的这一小段，约 300ms）；中途松手或换成别的影子即停 ----
let folding = { v: 0, t: -1 };
const FOLD_SUB = 4; // 每帧分几小步积分，刚度大时也稳
const FOLD_REST = 2.5e-3; // 约半个点（展开与收起差约 200pt）就算收好
function foldStep(time: number) {
  const g = ghost();
  if (!g || g.fold === undefined) return;
  const dt = folding.t < 0 ? 1 / 60 : Math.min(Math.max(time - folding.t, 0) / 1000, 1 / 20);
  folding.t = time;
  const { stiffness, damping, mass } = physics("soft");
  let x = g.fold;
  let v = folding.v;
  for (let i = 0; i < FOLD_SUB; i++) {
    const h = dt / FOLD_SUB;
    v += ((-stiffness * (x - 1) - damping * v) / mass) * h;
    x += v * h;
  }
  folding.v = v;
  const done = Math.abs(1 - x) < FOLD_REST && Math.abs(v) < FOLD_REST * 60;
  const { fold: _, ...rest } = g;
  ghost.set(done ? rest : { ...rest, fold: x });
  if (!done) requestAnimationFrame(foldStep);
}
// 返回这次按压是否是拖动（是则吞掉随后的点击）
export function releaseAt(page: Point): boolean {
  const p = press;
  press = null;
  if (!p?.moved) return false;
  const free = ghostOf(p, page);
  const shown = ghost();
  const from = shown ? { x: shown.x, y: shown.y, w: shown.w, h: shown.h } : free;
  const spot = settle(free, pointerOf(p, page), screens(), p.edge);
  // 浮着落下：朝向沿用影子最后的朝向（已经跳过了），落定后不再换一次
  const side = shown?.side;
  const to: Dock = !spot.edge && side ? { ...spot, side: sideOf(spot.rect, screenAt(screens(), center(spot.rect)).visible, side) } : spot;
  if (tracing) {
    void Storage.setItem("mark.trace", JSON.stringify(samples));
    void Storage.setItem("mark.hops", String(hops));
  }
  landing.set({ from, to });
  ghost.set(null);
  dragged = true;
  const { vx, vy } = motion;
  setTimeout(() => {
    place(to);
    setTimeout(() => {
      landing.set(null);
      settled.set({ n: settled().n + 1, edge: to.edge, vx, vy });
    }, SETTLE_MS);
  }, LAND_MS);
  return true;
}
export function cancelPress() {
  press = null;
  ghost.set(null);
}
export const wasDragged = () => dragged;
export function popOut() {
  const d = dock();
  if (!d.edge) return;
  poppedFrom.set(d.edge);
  place(unsnap(d, screens(), INSET));
}
