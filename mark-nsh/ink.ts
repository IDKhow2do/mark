/**
 * [INPUT]: 依赖 design 的 INK（十二色、四档粗细、荧光笔、编号与马赛克格子）、C / F / T（白与墨、字族与字重），os.ts 的 Point、Rect、Snap，NSH 的 OffscreenCanvas 与 Canvas 的 2D 上下文类型。
 * [OUTPUT]: 提供 Tool / Kind / KINDS / Size / Style / Shape（截图标注：形状、箭头、画笔、文字、编号、打码六个工具，每个工具几种样式）、
 *           arrowHead（箭头的三角）、tracesPath（哪种笔记下整串点：画笔与手写箭头）、smoothPath（把手画的一串点磨顺）、shapeBox（形状的外框）、badgeText（编号写什么：数字或字母）、hitShape（橡皮擦点中了哪一笔）、
 *           textExtent（一段字大概多宽多高：截图里打字的输入框跟着长），drawShapes（把形状画进任意 2D 上下文：屏上的 Canvas、工具条里的样式小样与导出的 OffscreenCanvas 共用一套画法）、
 *           Hsv / parseHex / hexOf / hsvOf（自选颜色：读人写的十六进制，与色相、饱和、明度互换），
 *           renderPng（选区的原图加标注画成 PNG 字节，原分辨率）与 useRenderer（换掉导出，预览与测试用：无头测试里没有离屏画布）。
 * [POS]: 截图的画法。标注一直是矢量（形状列表），只在导出时才画成像素；屏上看到的与导出的是同一个函数画的。
 *        坐标都是全局 pt：屏上的画布与导出各自按原点平移。打码用系统层写好的缩小底图（Snap.blur）：马赛克逐格取一点放大成块，模糊整块放大画回。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { imageURL } from "./imagePath";
import { OffscreenCanvas, type CanvasRenderingContext2D } from "nsh";
import { C, F, INK, T } from "./design";
import type { Point, Rect, Snap } from "./os";

// ---- 工具与样式：一个工具几种样式，工具条上一个按钮，样式在它的二级菜单里 ----
export const KINDS = {
  shape: ["rect", "round", "ellipse", "line"],
  arrow: ["single", "curve", "taper"],
  pen: ["pen", "marker"],
  text: ["plain", "label"],
  number: ["solid", "ring", "letter"],
  mosaic: ["mosaic", "blur"],
} as const;
export type Tool = keyof typeof KINDS;
export type Kind = (typeof KINDS)[Tool][number];
export type Size = 0 | 1 | 2 | 3;
// fill 只对矩形、圆角矩形、椭圆有用：实心
export type Style = { kind: Kind; color: string; size: Size; fill: boolean };
// points：形状、直箭头、渐粗箭头、打码为起止两点；画笔与手写箭头为拖过的一串点；文字与编号为一点（文字的左上、编号的圆心）
export type Shape = Style & { tool: Tool; points: Point[]; text?: string; n?: number };

const box = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

// 箭头头部：尖在 b，从 from 的方向来；长与宽随线宽，短箭头不超过全长的一半
export function arrowHead(from: Point, b: Point, width: number, len = Math.hypot(b.x - from.x, b.y - from.y)): [Point, Point, Point] {
  const d = Math.hypot(b.x - from.x, b.y - from.y) || 1;
  const head = Math.min(Math.max(10, width * 4), (len || 1) / 2);
  const ux = (b.x - from.x) / d,
    uy = (b.y - from.y) / d;
  const base = { x: b.x - ux * head, y: b.y - uy * head };
  const half = head * 0.55;
  return [b, { x: base.x - uy * half, y: base.y + ux * half }, { x: base.x + uy * half, y: base.y - ux * half }];
}
// 跟着手走的一笔（画笔与手写箭头）：拖动时记下整串点，其余只记起止
export const tracesPath = (s: Pick<Shape, "tool" | "kind">) => s.tool === "pen" || (s.tool === "arrow" && s.kind === "curve");
// 手抖的碎点先去掉（相邻不到 2pt 的并掉），再用 Chaikin 切角磨圆两遍：线条顺，又不离开手走过的地方
export function smoothPath(pts: Point[]): Point[] {
  let out = pts.filter((p, i) => i === 0 || i === pts.length - 1 || Math.hypot(p.x - pts[i - 1]!.x, p.y - pts[i - 1]!.y) >= 2);
  for (let k = 0; k < 2 && out.length > 2; k++) {
    const next: Point[] = [out[0]!];
    for (let i = 0; i < out.length - 1; i++) {
      const a = out[i]!,
        b = out[i + 1]!;
      next.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y }, { x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
    }
    next.push(out[out.length - 1]!);
    out = next;
  }
  return out;
}

// 形状占的范围（全局 pt）：太小的形状不收（误触）
export function shapeBox(s: Pick<Shape, "points">): Rect {
  const xs = s.points.map((p) => p.x),
    ys = s.points.map((p) => p.y);
  return box({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) });
}

// 编号写什么：数字，或字母（A…Z 之后接着 AA、AB）
export function badgeText(s: Pick<Shape, "kind" | "n">): string {
  const n = s.n ?? 1;
  if (s.kind !== "letter") return String(n);
  let out = "";
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) out = String.fromCharCode(65 + ((k - 1) % 26)) + out;
  return out;
}

const font = (size: Size) => `${T.semibold} ${INK.text[size]}px ${F.ui}`;
const LINE = 1.25; // 文字的行高是字号的几倍
const LABEL_PAD = { x: 6, y: 3 }; // 带底文字的衬底比字大出多少
// 白底用墨色字，其余用白字
const onColor = (color: string) => (color === C.inverse ? C.strong : C.inverse);
// 估一行字有多宽（无头里量不了字）：汉字一个字号宽，其余六成
const roughWidth = (line: string, px: number) => [...line].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? px : px * 0.6), 0);
function textBox(s: Shape, measure?: (line: string) => number): Rect {
  const px = INK.text[s.size]!;
  const lines = (s.text ?? "").split("\n");
  const w = Math.max(0, ...lines.map((l) => (measure ? measure(l) : roughWidth(l, px))));
  const a = s.points[0]!;
  return { x: a.x, y: a.y, w, h: lines.length * px * LINE };
}

// 一段字大概占多大（截图里打字的输入框跟着它长宽、长高）
export function textExtent(text: string, size: Size): { w: number; h: number } {
  const t = textBox({ tool: "text", kind: "plain", color: "", size, fill: false, points: [{ x: 0, y: 0 }], text });
  return { w: t.w, h: t.h };
}

type Base = Pick<Snap, "frame" | "blur" | "blurScale">;

// 手写箭头：顺着拖过的路，笔锋从细到粗（落笔轻、越写越实）；头是两笔勾出来的，一长一短，不是规整的三角
function drawHand(cx: CanvasRenderingContext2D, pts: Point[], w: number) {
  const seg = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i]!.x, p.y - pts[i]!.y));
  const total = seg.reduce((a, b) => a + b, 0) || 1;
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    run += seg[i - 1]!;
    cx.lineWidth = w * (HAND.start + (1 - HAND.start) * Math.min(1, run / total / HAND.full));
    cx.beginPath();
    cx.moveTo(pts[i - 1]!.x, pts[i - 1]!.y);
    cx.lineTo(pts[i]!.x, pts[i]!.y);
    cx.stroke();
  }
  // 头的朝向看最后一小段路（不看最后一个点，手在松开前常会抖一下）
  const tip = pts[pts.length - 1]!;
  const head = Math.min(Math.max(14, w * 4.5), total * 0.45);
  let back = 0,
    from = pts[0]!;
  for (let i = pts.length - 1; i > 0; i--) {
    back += seg[i - 1]!;
    from = pts[i - 1]!;
    if (back >= head * 0.8) break;
  }
  const a = Math.atan2(tip.y - from.y, tip.x - from.x);
  cx.lineWidth = w;
  cx.beginPath();
  for (const [turn, len] of HAND.barbs) {
    cx.moveTo(tip.x, tip.y);
    cx.lineTo(tip.x - Math.cos(a + turn) * head * len, tip.y - Math.sin(a + turn) * head * len);
  }
  cx.stroke();
}
// 两根倒钩：张开的角度（弧度）与长短，略不对称才像手写
const HAND = { start: 0.4, full: 0.6, barbs: [[0.5, 1], [-0.44, 0.82]] as const };

function drawArrow(cx: CanvasRenderingContext2D, s: Shape, a: Point, b: Point, w: number) {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  switch (s.kind) {
    case "curve":
      drawHand(cx, smoothPath(s.points.length > 1 ? s.points : [a, b]), w);
      break;
    case "taper": {
      // 尾巴细、越往前越粗，头部更大：一整块填色
      const d = len || 1;
      const ux = (b.x - a.x) / d,
        uy = (b.y - a.y) / d;
      const hl = Math.min(Math.max(14, w * 5), d * 0.6);
      const base = { x: b.x - ux * hl, y: b.y - uy * hl };
      const tail = w * 0.3,
        neck = w * 1.2,
        wing = hl * 0.6;
      cx.beginPath();
      cx.moveTo(a.x - uy * tail, a.y + ux * tail);
      cx.lineTo(base.x - uy * neck, base.y + ux * neck);
      cx.lineTo(base.x - uy * wing, base.y + ux * wing);
      cx.lineTo(b.x, b.y);
      cx.lineTo(base.x + uy * wing, base.y - ux * wing);
      cx.lineTo(base.x + uy * neck, base.y - ux * neck);
      cx.lineTo(a.x + uy * tail, a.y - ux * tail);
      cx.closePath();
      cx.fill();
      break;
    }
    default: {
      // 直箭头：头的底边往尖里收一点（燕尾），线收在收进去的那一点
      const [t, l, r] = arrowHead(a, b, w, len);
      const notch = { x: t.x + ((l.x + r.x) / 2 - t.x) * NOTCH, y: t.y + ((l.y + r.y) / 2 - t.y) * NOTCH };
      cx.beginPath();
      cx.moveTo(a.x, a.y);
      cx.lineTo(notch.x, notch.y);
      cx.stroke();
      cx.beginPath();
      cx.moveTo(t.x, t.y);
      cx.lineTo(l.x, l.y);
      cx.lineTo(notch.x, notch.y);
      cx.lineTo(r.x, r.y);
      cx.closePath();
      cx.fill();
    }
  }
}
const NOTCH = 0.75; // 燕尾收进到头长的几成

// 打码：马赛克按全局 pt 的格子对齐（拖动时格子不跳），每格取缩小底图里格子中心那一个像素放大成块；模糊把那一块底图整块放大
const MAX_CELLS = 6000; // 格子太多时放大格子，屏上重画不卡
function drawMosaic(cx: CanvasRenderingContext2D, s: Shape, r: Rect, snap: Base) {
  const k = snap.blurScale;
  const src = imageURL(snap.blur);
  cx.beginPath();
  cx.rect(r.x, r.y, r.w, r.h);
  cx.clip();
  if (s.kind === "blur") {
    cx.drawImage(src, (r.x - snap.frame.x) * k, (r.y - snap.frame.y) * k, r.w * k, r.h * k, r.x, r.y, r.w, r.h);
    return;
  }
  let cell = INK.cells[s.size]!;
  while ((r.w / cell) * (r.h / cell) > MAX_CELLS) cell *= 1.5;
  const x0 = Math.floor(r.x / cell) * cell,
    y0 = Math.floor(r.y / cell) * cell;
  const maxX = Math.max(0, Math.floor(snap.frame.w * k) - 1),
    maxY = Math.max(0, Math.floor(snap.frame.h * k) - 1);
  for (let y = y0; y < r.y + r.h; y += cell)
    for (let x = x0; x < r.x + r.w; x += cell) {
      const sx = Math.min(maxX, Math.max(0, Math.floor((x + cell / 2 - snap.frame.x) * k)));
      const sy = Math.min(maxY, Math.max(0, Math.floor((y + cell / 2 - snap.frame.y) * k)));
      cx.drawImage(src, sx, sy, 1, 1, x, y, cell, cell);
    }
}

function drawOne(cx: CanvasRenderingContext2D, s: Shape, snap?: Base) {
  const w = INK.widths[s.size]!;
  const [a, b] = [s.points[0]!, s.points[s.points.length - 1]!];
  cx.save();
  cx.strokeStyle = s.color;
  cx.fillStyle = s.color;
  cx.lineWidth = w;
  cx.lineJoin = "round";
  cx.lineCap = "round";
  switch (s.tool) {
    case "shape": {
      const r = box(a, b);
      cx.beginPath();
      if (s.kind === "line") {
        cx.moveTo(a.x, a.y);
        cx.lineTo(b.x, b.y);
        cx.stroke();
        break;
      }
      if (s.kind === "ellipse") cx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
      else if (s.kind === "round") cx.roundRect(r.x, r.y, r.w, r.h, Math.min(16, r.w / 4, r.h / 4));
      else cx.rect(r.x, r.y, r.w, r.h);
      if (s.fill) cx.fill();
      else cx.stroke();
      break;
    }
    case "arrow":
      drawArrow(cx, s, a, b, w);
      break;
    case "pen": {
      if (s.kind === "marker") {
        cx.lineWidth = w * INK.marker;
        cx.globalAlpha = INK.markerAlpha;
        cx.lineCap = "butt";
      }
      // 磨圆后过每两点的中点画二次曲线：拐弯处不再一折一折
      const pts = smoothPath(s.points);
      cx.beginPath();
      cx.moveTo(a.x, a.y);
      for (let i = 1; i < pts.length - 1; i++) {
        const p = pts[i]!,
          q = pts[i + 1]!;
        cx.quadraticCurveTo(p.x, p.y, (p.x + q.x) / 2, (p.y + q.y) / 2);
      }
      if (pts.length > 1) cx.lineTo(b.x, b.y);
      else cx.lineTo(a.x + 0.1, a.y);
      cx.stroke();
      break;
    }
    case "text": {
      const px = INK.text[s.size]!;
      cx.font = font(s.size);
      cx.textBaseline = "top";
      cx.textAlign = "left";
      if (s.kind === "label") {
        // 带底：一块圆角衬底，字用反色，压在花哨的背景上也读得清
        const t = textBox(s, (l) => cx.measureText(l).width);
        cx.beginPath();
        cx.roundRect(t.x - LABEL_PAD.x, t.y - LABEL_PAD.y, t.w + 2 * LABEL_PAD.x, t.h + 2 * LABEL_PAD.y, LABEL_PAD.x);
        cx.fill();
        cx.fillStyle = onColor(s.color);
      }
      (s.text ?? "").split("\n").forEach((line, i) => cx.fillText(line, a.x, a.y + i * px * LINE));
      break;
    }
    case "number": {
      const r = INK.badge[s.size]!;
      const label = badgeText(s);
      cx.beginPath();
      cx.arc(a.x, a.y, r, 0, Math.PI * 2);
      if (s.kind === "ring") {
        // 空心：白底描边，字用本色
        cx.fillStyle = onColor(s.color);
        cx.fill();
        cx.lineWidth = Math.max(2, r / 5);
        cx.stroke();
        cx.fillStyle = s.color;
      } else {
        cx.fill();
        cx.fillStyle = onColor(s.color);
      }
      cx.font = `${T.semibold} ${Math.round(r * (label.length > 1 ? 0.95 : 1.15))}px ${F.ui}`;
      cx.textAlign = "center";
      cx.textBaseline = "middle";
      cx.fillText(label, a.x, a.y);
      break;
    }
    case "mosaic": {
      const r = box(a, b);
      if (snap && r.w >= 1 && r.h >= 1) drawMosaic(cx, s, r, snap);
      break;
    }
  }
  cx.restore();
}

// 把形状画进 cx：origin 为画布左上角对应的全局 pt，clip 时只画在那块里（选区）
export function drawShapes(cx: CanvasRenderingContext2D, shapes: Shape[], origin: Point, snap?: Base, clip?: Rect) {
  cx.save();
  cx.translate(-origin.x, -origin.y);
  if (clip) {
    cx.beginPath();
    cx.rect(clip.x, clip.y, clip.w, clip.h);
    cx.clip();
  }
  for (const s of shapes) drawOne(cx, s, snap);
  cx.restore();
}

// ---- 橡皮擦：点中了哪一笔（从最上面的往下找）；都没点中为 -1 ----
const SLOP = 6;
function nearSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
function nearPath(p: Point, pts: Point[]): number {
  if (pts.length === 1) return Math.hypot(p.x - pts[0]!.x, p.y - pts[0]!.y);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) best = Math.min(best, nearSegment(p, pts[i - 1]!, pts[i]!));
  return best;
}
const inside = (r: Rect, p: Point, pad: number) => p.x >= r.x - pad && p.y >= r.y - pad && p.x <= r.x + r.w + pad && p.y <= r.y + r.h + pad;
function hits(s: Shape, p: Point): boolean {
  const w = INK.widths[s.size]!;
  const slop = Math.max(SLOP, w / 2 + 3);
  const [a, b] = [s.points[0]!, s.points[s.points.length - 1]!];
  switch (s.tool) {
    case "shape":
      if (s.kind === "line") return nearSegment(p, a, b) <= slop;
      return inside(box(a, b), p, slop);
    case "arrow":
      if (s.kind === "curve") return nearPath(p, s.points) <= slop;
      return nearSegment(p, a, b) <= slop + (s.kind === "taper" ? w : 0);
    case "pen":
      return nearPath(p, s.points) <= slop * (s.kind === "marker" ? INK.marker / 2 : 1);
    case "text":
      return inside(textBox(s), p, SLOP + LABEL_PAD.x);
    case "number":
      return Math.hypot(p.x - a.x, p.y - a.y) <= INK.badge[s.size]! + SLOP;
    case "mosaic":
      return inside(box(a, b), p, 0);
  }
}
export function hitShape(shapes: Shape[], p: Point): number {
  for (let i = shapes.length - 1; i >= 0; i--) if (hits(shapes[i]!, p)) return i;
  return -1;
}

// ---- 自选颜色：人写的十六进制（# 可省，三位展开）与 HSV（h 0–360，s、v 0–1）互换；标注里一律存小写 #rrggbb ----
export type Hsv = { h: number; s: number; v: number };
export function parseHex(text: string): string | null {
  const m = text.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(m)) return "#" + [...m].map((c) => c + c).join("");
  return /^[0-9a-f]{6}$/.test(m) ? "#" + m : null;
}
export function hexOf(c: Hsv): string {
  const f = (n: number) => {
    const k = (n + c.h / 60) % 6;
    return c.v - c.v * c.s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return "#" + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("");
}
export function hsvOf(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b),
    d = max - Math.min(r, g, b);
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: max ? d / max : 0, v: max };
}

// ---- 导出：选区的原图加标注，按原分辨率画成 PNG（截下的屏每 pt 几个像素，导出就是几倍） ----
export type Renderer = (snap: Snap, sel: Rect, shapes: Shape[]) => Promise<Uint8Array>;
async function offscreen(snap: Snap, sel: Rect, shapes: Shape[]): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(sel.w, sel.h);
  const cx = canvas.getContext("2d");
  const s = snap.scale;
  cx.drawImage(imageURL(snap.image), (sel.x - snap.frame.x) * s, (sel.y - snap.frame.y) * s, sel.w * s, sel.h * s, 0, 0, sel.w, sel.h);
  drawShapes(cx, shapes, { x: sel.x, y: sel.y }, snap);
  const blob = await canvas.convertToBlob({ type: "image/png", scale: s });
  return new Uint8Array(await blob.arrayBuffer());
}
let renderer: Renderer = offscreen;
export const renderPng: Renderer = (snap, sel, shapes) => renderer(snap, sel, shapes);
export const useRenderer = (r: Renderer) => (renderer = r);
