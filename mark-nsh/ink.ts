/**
 * [INPUT]: 依赖 design 的 INK（十二色、四档粗细、荧光笔、编号与马赛克格子）、C / F / T（白与墨、字族与字重），os.ts 的 Point、Rect、Snap，NSH 的 OffscreenCanvas 与 Canvas 的 2D 上下文类型。
 * [OUTPUT]: 提供 Tool / Kind / KINDS / Size / Style / Shape（截图标注：形状、箭头、画笔、文字、编号、打码六个工具，每个工具几种样式）、
 *           arrowHead（箭头的三角）、curveControl（弯箭头的控制点）、shapeBox（形状的外框）、badgeText（编号写什么：数字或字母）、hitShape（橡皮擦点中了哪一笔）、
 *           drawShapes（把形状画进任意 2D 上下文：屏上的 Canvas、工具条里的样式小样与导出的 OffscreenCanvas 共用一套画法）、
 *           Hsv / parseHex / hexOf / hsvOf（自选颜色：读人写的十六进制，与色相、饱和、明度互换），
 *           renderPng（选区的原图加标注画成 PNG 字节，原分辨率）与 useRenderer（换掉导出，预览与测试用：无头测试里没有离屏画布）。
 * [POS]: 截图的画法。标注一直是矢量（形状列表），只在导出时才画成像素；屏上看到的与导出的是同一个函数画的。
 *        坐标都是全局 pt：屏上的画布与导出各自按原点平移。打码用系统层写好的缩小底图（Snap.blur）：马赛克逐格取一点放大成块，模糊整块放大画回。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { OffscreenCanvas, type CanvasRenderingContext2D } from "nsh";
import { C, F, INK, T } from "./design";
import type { Point, Rect, Snap } from "./os";

// ---- 工具与样式：一个工具几种样式，工具条上一个按钮，样式在它的二级菜单里 ----
export const KINDS = {
  shape: ["rect", "round", "ellipse", "line"],
  arrow: ["single", "double", "curve", "taper"],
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
// points：形状、箭头、打码为起止两点；画笔为一串点；文字与编号为一点（文字的左上、编号的圆心）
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
// 弯箭头：控制点在中点往左偏出全长的四分之一（从 a 看向 b 的左手边）
export function curveControl(a: Point, b: Point): Point {
  const mx = (a.x + b.x) / 2,
    my = (a.y + b.y) / 2;
  return { x: mx + (b.y - a.y) * 0.25, y: my - (b.x - a.x) * 0.25 };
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

type Base = Pick<Snap, "frame" | "blur" | "blurScale">;

function drawArrow(cx: CanvasRenderingContext2D, s: Shape, a: Point, b: Point, w: number) {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const head = (from: Point, tip: Point) => {
    const [t, l, r] = arrowHead(from, tip, w, len);
    cx.beginPath();
    cx.moveTo(t.x, t.y);
    cx.lineTo(l.x, l.y);
    cx.lineTo(r.x, r.y);
    cx.closePath();
    cx.fill();
    return { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 };
  };
  switch (s.kind) {
    case "curve": {
      const c = curveControl(a, b);
      const end = head(c, b);
      cx.beginPath();
      cx.moveTo(a.x, a.y);
      cx.quadraticCurveTo(c.x, c.y, end.x, end.y);
      cx.stroke();
      break;
    }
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
      const end = head(a, b);
      const start = s.kind === "double" ? head(b, a) : a;
      cx.beginPath();
      cx.moveTo(start.x, start.y);
      cx.lineTo(end.x, end.y);
      cx.stroke();
    }
  }
}

// 打码：马赛克按全局 pt 的格子对齐（拖动时格子不跳），每格取缩小底图里格子中心那一个像素放大成块；模糊把那一块底图整块放大
const MAX_CELLS = 6000; // 格子太多时放大格子，屏上重画不卡
function drawMosaic(cx: CanvasRenderingContext2D, s: Shape, r: Rect, snap: Base) {
  const k = snap.blurScale;
  const src = "file://" + snap.blur;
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
      cx.beginPath();
      cx.moveTo(a.x, a.y);
      for (const p of s.points.slice(1)) cx.lineTo(p.x, p.y);
      if (s.points.length === 1) cx.lineTo(a.x + 0.1, a.y);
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
    case "arrow": {
      if (s.kind !== "curve") return nearSegment(p, a, b) <= slop + (s.kind === "taper" ? w : 0);
      const c = curveControl(a, b);
      const pts = Array.from({ length: 17 }, (_, i) => {
        const t = i / 16;
        return { x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * c.x + t * t * b.x, y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * c.y + t * t * b.y };
      });
      return nearPath(p, pts) <= slop;
    }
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
  cx.drawImage("file://" + snap.image, (sel.x - snap.frame.x) * s, (sel.y - snap.frame.y) * s, sel.w * s, sel.h * s, 0, 0, sel.w, sel.h);
  drawShapes(cx, shapes, { x: sel.x, y: sel.y }, snap);
  const blob = await canvas.convertToBlob({ type: "image/png", scale: s });
  return new Uint8Array(await blob.arrayBuffer());
}
let renderer: Renderer = offscreen;
export const renderPng: Renderer = (snap, sel, shapes) => renderer(snap, sel, shapes);
export const useRenderer = (r: Renderer) => (renderer = r);
