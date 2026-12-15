/**
 * [INPUT]: 依赖 design 的 INK（颜色、三档粗细、荧光笔与编号的画法）、F / T（字族与字重），os.ts 的 Point、Rect、Snap，NSH 的 OffscreenCanvas 与 Canvas 的 2D 上下文类型。
 * [OUTPUT]: 提供 Tool / Shape / Size（截图标注的形状：矩形、箭头、画笔、荧光笔、文字、编号、打码）、arrowHead（箭头的三角）、shapeBox（形状的外框）、
 *           drawShapes（把形状画进任意 2D 上下文：屏上的 Canvas 与导出的 OffscreenCanvas 共用一套画法）、
 *           renderPng（选区的原图加标注画成 PNG 字节，原分辨率）与 useRenderer（换掉导出，预览与测试用：无头测试里没有离屏画布）。
 * [POS]: 截图的画法。标注一直是矢量（形状列表），只在导出时才画成像素；屏上看到的与导出的是同一个函数画的。
 *        坐标都是全局 pt：屏上的画布与导出各自按原点平移。打码用系统层写好的缩小底图（Snap.blur）放大画回那一块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { OffscreenCanvas, type CanvasRenderingContext2D } from "nsh";
import { C, F, INK, T } from "./design";
import type { Point, Rect, Snap } from "./os";

export type Tool = "rect" | "arrow" | "pen" | "marker" | "text" | "number" | "mosaic";
export type Size = 0 | 1 | 2;
// points：矩形、箭头、打码为起止两点；画笔、荧光笔为一串点；文字与编号为一点（文字的左上、编号的圆心）
export type Shape = { tool: Tool; color: string; size: Size; points: Point[]; text?: string; n?: number };

const box = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

// 箭头头部：尖在 b，长与宽随线宽，短箭头不超过全长的一半
export function arrowHead(a: Point, b: Point, width: number): [Point, Point, Point] {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const head = Math.min(Math.max(10, width * 4), len / 2);
  const ux = (b.x - a.x) / len,
    uy = (b.y - a.y) / len;
  const base = { x: b.x - ux * head, y: b.y - uy * head };
  const half = head * 0.55;
  return [b, { x: base.x - uy * half, y: base.y + ux * half }, { x: base.x + uy * half, y: base.y - ux * half }];
}

// 形状占的范围（全局 pt）：太小的形状不收（误触）
export function shapeBox(s: Shape): Rect {
  const xs = s.points.map((p) => p.x),
    ys = s.points.map((p) => p.y);
  return box({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) });
}

const font = (size: Size) => `${T.semibold} ${INK.text[size]}px ${F.ui}`;
// 白底编号用墨色字，其余用白字
const onColor = (color: string) => (color === C.inverse ? C.strong : C.inverse);

function drawOne(cx: CanvasRenderingContext2D, s: Shape, snap?: Pick<Snap, "frame" | "blur" | "blurScale">) {
  const w = INK.widths[s.size]!;
  const [a, b] = [s.points[0]!, s.points[s.points.length - 1]!];
  cx.save();
  cx.strokeStyle = s.color;
  cx.fillStyle = s.color;
  cx.lineWidth = w;
  cx.lineJoin = "round";
  cx.lineCap = "round";
  switch (s.tool) {
    case "rect": {
      const r = box(a, b);
      cx.strokeRect(r.x, r.y, r.w, r.h);
      break;
    }
    case "arrow": {
      const [tip, l, r] = arrowHead(a, b, w);
      cx.beginPath();
      cx.moveTo(a.x, a.y);
      cx.lineTo((l.x + r.x) / 2, (l.y + r.y) / 2);
      cx.stroke();
      cx.beginPath();
      cx.moveTo(tip.x, tip.y);
      cx.lineTo(l.x, l.y);
      cx.lineTo(r.x, r.y);
      cx.closePath();
      cx.fill();
      break;
    }
    case "pen":
    case "marker": {
      if (s.tool === "marker") {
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
      cx.font = font(s.size);
      cx.textBaseline = "top";
      cx.textAlign = "left";
      (s.text ?? "").split("\n").forEach((line, i) => cx.fillText(line, a.x, a.y + i * INK.text[s.size]! * 1.25));
      break;
    }
    case "number": {
      const r = INK.badge[s.size]!;
      cx.beginPath();
      cx.arc(a.x, a.y, r, 0, Math.PI * 2);
      cx.fill();
      cx.fillStyle = onColor(s.color);
      cx.font = `${T.semibold} ${Math.round(r * 1.15)}px ${F.ui}`;
      cx.textAlign = "center";
      cx.textBaseline = "middle";
      cx.fillText(String(s.n ?? 1), a.x, a.y);
      break;
    }
    case "mosaic": {
      const r = box(a, b);
      if (!snap || r.w < 1 || r.h < 1) break;
      const k = snap.blurScale;
      cx.beginPath();
      cx.rect(r.x, r.y, r.w, r.h);
      cx.clip();
      cx.drawImage("file://" + snap.blur, (r.x - snap.frame.x) * k, (r.y - snap.frame.y) * k, r.w * k, r.h * k, r.x, r.y, r.w, r.h);
      break;
    }
  }
  cx.restore();
}

// 把形状画进 cx：origin 为画布左上角对应的全局 pt，clip 时只画在那块里（选区）
export function drawShapes(cx: CanvasRenderingContext2D, shapes: Shape[], origin: Point, snap?: Pick<Snap, "frame" | "blur" | "blurScale">, clip?: Rect) {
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
