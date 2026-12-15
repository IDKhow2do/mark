/**
 * [INPUT]: 依赖 design 的 M.hop 与 SPRING.hop（设计变量），geometry 的 HANDLE / PILL / Side，
 *           NSH 的 createAnimatedValue、reduceMotion 与 AnimatedNode。
 * [OUTPUT]: 提供 springAt（阻尼弹簧的解析解）、slotX（收起的把手里笔与抓手的横向位置）、hopPose（某一刻笔与抓手的样子，纯函数）、
 *           Hop（一跳的进度账本：flip 换边、at 读某一刻，纯逻辑，单测直接跑）、createHop（把手里的原生动画值，Pill 用）。
 * [POS]: 拖动中把手换展开朝向时，笔与抓手换边的一跳（皮克斯式）：预备时两个都压扁一下，笔沿一道短弧跳过抓手、空中沿弧拉长，
 *        抓手晚一点从下面滑过去（重叠动作），落地按越过的量压扁、至多回弹一次（跟随动作）。只动里面的两样，外框照旧跟手；
 *        全是原生动画值：进度按账本（同一条弹簧的解析解）采样成关键帧，换边那一下一次交给原生，不逐帧提交、不起计时器。
 *        半空中折返时从当下的位置与速度接着走，不重来、不跳。减少动效时只交叉淡入。
 *        换边的瞬间排布已镜像：进度 p 表示还差多少回到新位置（p = 0 是旧位置，1 是新位置），所以折返就是 p → 1 - p、速度反向。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { createAnimatedValue, Easing, reduceMotion, type AnimatedNode } from "nsh";
import { M, physics } from "./design";
import { HANDLE, PILL, type Side } from "./geometry";

type Spring = { stiffness: number; damping: number; mass: number };
const HOP = physics("hop");

// 阻尼弹簧从 from（速度 v0，单位每秒）朝 to 走了 t 秒：位置与速度。欠阻尼用解析解，阻尼比 ≥ 1 时按临界阻尼
export function springAt(t: number, from: number, v0: number, s: Spring = HOP, to = 1): { x: number; v: number } {
  const w0 = Math.sqrt(s.stiffness / s.mass);
  const z = s.damping / (2 * Math.sqrt(s.stiffness * s.mass));
  const x0 = from - to;
  if (z < 1) {
    const wd = w0 * Math.sqrt(1 - z * z);
    const b = (v0 + z * w0 * x0) / wd;
    const e = Math.exp(-z * w0 * t);
    const c = Math.cos(wd * t),
      sn = Math.sin(wd * t);
    return { x: to + e * (x0 * c + b * sn), v: e * ((b * wd - z * w0 * x0) * c - (x0 * wd + z * w0 * b) * sn) };
  }
  const k = v0 + w0 * x0;
  const e = Math.exp(-w0 * t);
  return { x: to + (x0 + k * t) * e, v: (v0 - w0 * k * t) * e };
}

// 收起的把手里抓手与笔的左边（pt）：朝右展开时抓手在左，朝左时镜像（两头留白也对调）
export function slotX(side: Side) {
  const h = HANDLE;
  if (side === "right") return { grip: h.padStart, pen: h.padStart + h.grip + h.gripGap };
  const grip = PILL.w - h.padStart - h.grip;
  return { grip, pen: grip - h.gripGap - h.button };
}
const other = (s: Side): Side => (s === "left" ? "right" : "left");
// 换到 side 时，旧位置相对新位置差多少（p = 0 时的平移）
export const hopDistance = (side: Side) => {
  const from = slotX(other(side)),
    to = slotX(side);
  return { pen: from.pen - to.pen, grip: from.grip - to.grip };
};

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
// 落地压扁：越过终点（或折返时越过起点）每 1% 压扁 LAND%
const LAND = 1.5;
// 某一刻的样子。p：笔的进度；g：抓手的进度；a：预备压扁（0..1）。都相对换边后的排布
export function hopPose(p: number, g: number, a: number, side: Side) {
  const d = hopDistance(side);
  const air = Math.sin(Math.PI * clamp01(p)); // 弧顶为 1，两头为 0
  const over = Math.max(0, p - 1) + Math.max(0, -p); // 越过的量
  const k = M.hop.squash;
  return {
    pen: {
      x: (1 - p) * d.pen,
      y: -M.hop.arc * 4 * p * (1 - p), // 一道短弧：中间最高，越过终点时微微下沉
      sx: 1 + M.hop.stretch * air + (k / 2) * a + (LAND / 2) * over,
      sy: 1 - (M.hop.stretch / 2) * air - k * a - LAND * over,
    },
    grip: { x: (1 - g) * d.grip, sx: 1 + (k / 2) * a, sy: 1 - k * a },
  };
}

// ---- 进度账本：原生动画值的位置读不到（只能异步问），折返时要知道它此刻在哪、多快，所以按同一条弹簧在这边算 ----
type Run = { x0: number; v0: number; t0: number }; // 从 t0（毫秒）起，从 x0 以 v0 朝 1 走
const REST = 1e-3;
export class Hop {
  pen: Run | null = null;
  grip: Run | null = null;
  anticipating: { t0: number } | null = null;
  // 某一刻：笔、抓手的进度与速度，预备压扁几成
  at(t: number) {
    const where = (r: Run | null) => (!r ? { x: 1, v: 0 } : t <= r.t0 ? { x: r.x0, v: 0 } : springAt((t - r.t0) / 1000, r.x0, r.v0));
    const a = this.anticipating ? anticipation(t - this.anticipating.t0) : 0;
    return { p: where(this.pen), g: where(this.grip), a };
  }
  resting(t: number) {
    const { p, g } = this.at(t);
    return Math.abs(1 - p.x) < REST && Math.abs(p.v) < REST * 60 && Math.abs(1 - g.x) < REST && Math.abs(g.v) < REST * 60;
  }
  // 换边：返回这一跳要怎么起（从静止起跳要预备；半空中折返从当下接着走）
  flip(t: number): { pen: Run; grip: Run; anticipate: boolean } {
    const now = this.at(t);
    const still = this.resting(t);
    // 镜像：换边后新的排布里，同一处是 1 - x，速度反向
    const pen = { x0: 1 - now.p.x, v0: -now.p.v, t0: still ? t + M.hop.anticipate : t };
    const grip = { x0: 1 - now.g.x, v0: -now.g.v, t0: still ? t + M.hop.anticipate + M.hop.lag : t };
    this.pen = pen;
    this.grip = grip;
    this.anticipating = still ? { t0: t } : null;
    return { pen, grip, anticipate: still };
  }
}
// 预备：0 → 1 用 anticipate 这么久压下去，起跳后按 hop 弹簧弹回 0
function anticipation(dt: number) {
  const A = M.hop.anticipate;
  if (dt <= 0) return 0;
  if (dt <= A) return dt / A;
  return Math.max(0, springAt((dt - A) / 1000, 1, 0, HOP, 0).x);
}

// ---- 原生动画值：p、g、a 三个进度，样子由 hopPose 采样成分段线性表，原生那边照表插值。
// 进度本身也按账本采样成关键帧，换边那一下一次交给原生（预备、抓手晚一点都在关键帧里），不再起计时器：
// 计时器里再碰动画值会多一次提交，拖动中每步只许一次 ----
const SPAN = 600; // 一跳连预备与回弹最长这么久（ms），之后已静止
const FRAME = 8; // 关键帧间隔（ms）
const SAMPLES = Array.from({ length: 33 }, (_, i) => -0.3 + i * 0.05);
const table = (f: (p: number) => number) => ({ inputRange: SAMPLES, outputRange: SAMPLES.map(f), extrapolate: "clamp" as const });
const ARC = table((p) => hopPose(p, 1, 0, "right").pen.y);
const PEN_SX = table((p) => hopPose(p, 1, 0, "right").pen.sx);
const PEN_SY = table((p) => hopPose(p, 1, 0, "right").pen.sy);

export function createHop() {
  const book = new Hop();
  const p = createAnimatedValue(1),
    g = createAnimatedValue(1),
    a = createAnimatedValue(0),
    fade = createAnimatedValue(1);
  const play = (value: typeof p, at: (dt: number) => number) => {
    const frames = Array.from({ length: SPAN / FRAME + 1 }, (_, i) => at(i * FRAME));
    value.set(frames[0]!);
    void value.keyframes(frames, { duration: SPAN, easing: Easing.linear });
  };
  function flip() {
    if (reduceMotion()) {
      // 减少动效：直接换位，交叉淡入
      book.pen = book.grip = book.anticipating = null;
      p.set(1);
      g.set(1);
      a.set(0);
      fade.set(0);
      void fade.timing(1, { duration: M.fast });
      return;
    }
    const t = performance.now();
    const before = book.at(t).a;
    book.flip(t);
    play(p, (dt) => book.at(t + dt).p.x);
    play(g, (dt) => book.at(t + dt).g.x);
    // 折返时不再预备：压扁从当下按弹簧弹回 0
    play(a, (dt) => (book.anticipating ? book.at(t + dt).a : Math.max(0, springAt(dt / 1000, before, 0, HOP, 0).x)));
  }
  // side 为换边后的朝向：平移的距离随朝向反号，弧与缩放照表
  function style(side: Side) {
    const d = hopDistance(side);
    const k = M.hop.squash;
    const squashX = a.mul(k / 2),
      squashY = a.mul(-k);
    const pen: AnimatedNode[] = [p.mul(-d.pen).add(d.pen), p.interpolate(ARC), p.interpolate(PEN_SX).add(squashX), p.interpolate(PEN_SY).add(squashY)];
    const grip: AnimatedNode[] = [g.mul(-d.grip).add(d.grip), squashX.add(1), squashY.add(1)];
    return {
      pen: { opacity: fade, transform: [{ translateX: pen[0]! }, { translateY: pen[1]! }, { scaleX: pen[2]! }, { scaleY: pen[3]! }] },
      grip: { opacity: fade, transform: [{ translateX: grip[0]! }, { scaleX: grip[1]! }, { scaleY: grip[2]! }] },
    };
  }
  return { flip, style };
}
