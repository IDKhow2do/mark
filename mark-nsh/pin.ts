/**
 * [INPUT]: 依赖 system 的 os()（指针、截图目录）与 osAsync()（读剪贴板图片、写图、复制、另存为），projects 的 saveImageItem，dock 的屏幕列表，geometry 的 screenAt / clampRect / clamp，
 *           ui 的 notify，design 的 M.crumb（缩放比例露多久），NSH signal 与 fs/promises 的 readFile（钉图的字节，存进组与另存为用）。
 * [OUTPUT]: 提供钉在屏上的图：Pin、pins、pinRect（现在的范围）、pinPath（下一张钉图的文件名）、addPin、closePin、movePin、zoomPin（绕指针缩放）、edgeAt / resizeBy / resizePin（拖边或角改大小，保持比例、对边不动）、resetPin（回到 100%）、
 *           fadePin（透明度）、zoomShown（刚缩放过、露比例的那张）、copyPin、savePin（存进当前组）、saveAsPin、pinClipboard（钉住剪贴板里的图，只在用户点了才读剪贴板）、
 *           pinMenu（右键菜单开在哪张、哪儿）、focusedPin（拿着键盘的那张）。
 * [POS]: 钉图的状态与动作，不画界面（Pinned.tsx 画）。钉图只在这次运行里有，不存盘；图在截图的暂存目录里，下次启动时清掉。
 *        钉图是 Mark 自己的窗口：截图与批注截屏默认都不含它（系统层排除 Mark 进程），includeSelf 时才在。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { imageName } from "./imagePath";
import { signal } from "nsh";
import { readFile } from "fs/promises";
import { M } from "./design";
import { screens } from "./dock";
import { clamp, clampRect, screenAt } from "./geometry";
import type { Point, Rect } from "./os";
import { saveImageItem } from "./projects";
import { os, osAsync } from "./system";
import { notify } from "./ui";

// base：100% 时的大小（pt，截下时的选区大小，或剪贴板图的像素按所在屏换成 pt）；at：窗口左上角（全局 pt）
export type Pin = { id: string; path: string; base: { w: number; h: number }; at: Point; zoom: number; opacity: number };
export const pins = signal<Pin[]>([]);
export const pinMenu = signal<{ id: string; at: Point } | null>(null);
export const focusedPin = signal<string | null>(null);
export const zoomShown = signal<string | null>(null);
const ZOOM = { min: 0.1, max: 8 };
const FADE = { min: 0.2, max: 1 };

let seq = 0;
export const pinPath = (dir: string) => `${dir}/pin-${++seq}.png`;
export const pinRect = (p: Pin): Rect => ({ x: p.at.x, y: p.at.y, w: Math.round(p.base.w * p.zoom), h: Math.round(p.base.h * p.zoom) });
const find = (id: string) => pins().find((p) => p.id === id);
const update = (id: string, change: (p: Pin) => Pin) => pins.set(pins().map((p) => (p.id === id ? change(p) : p)));

// 钉在 rect（全局 pt）那儿，1:1
export function addPin(path: string, rect: Rect): Pin {
  const pin: Pin = { id: "pin-" + seq + "-" + pins().length, path, base: { w: rect.w, h: rect.h }, at: { x: rect.x, y: rect.y }, zoom: 1, opacity: 1 };
  pins.set([...pins(), pin]);
  return pin;
}
export function closePin(id: string) {
  pins.set(pins().filter((p) => p.id !== id));
  if (pinMenu()?.id === id) pinMenu.set(null);
  if (focusedPin() === id) focusedPin.set(null);
}
export const movePin = (id: string, at: Point) => update(id, (p) => ({ ...p, at }));

// 缩放后露一下比例，M.crumb 后收（与粒度小签同一个停留时长）
let shown: ReturnType<typeof setTimeout> | undefined;
function flash(id: string) {
  zoomShown.set(id);
  clearTimeout(shown);
  shown = setTimeout(() => zoomShown.set(null), M.crumb);
}
// 绕 anchor（全局 pt，一般是指针）缩放：指针下的那一点不动
export function zoomPin(id: string, factor: number, anchor: Point) {
  update(id, (p) => {
    const zoom = clamp(p.zoom * factor, ZOOM.min, ZOOM.max);
    const k = zoom / p.zoom;
    return { ...p, zoom, at: { x: anchor.x - (anchor.x - p.at.x) * k, y: anchor.y - (anchor.y - p.at.y) * k } };
  });
  flash(id);
}
// ---- 拖边改大小：贴着边 EDGE pt 以内按下就是拖边；保持比例，对边（拖角时对角）不动，只拖上下或左右边时另一向居中 ----
export type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const EDGE = 8;
// 点 p 落在 r 的哪条边或哪个角上（都在 r 里面量）；太小的图边带收窄，中间总留一块能拖着挪
export function edgeAt(r: Rect, p: Point): Edge | null {
  if (p.x < r.x || p.y < r.y || p.x > r.x + r.w || p.y > r.y + r.h) return null;
  const band = Math.min(EDGE, r.w / 4, r.h / 4);
  const v = p.y - r.y <= band ? "n" : r.y + r.h - p.y <= band ? "s" : "";
  const h = p.x - r.x <= band ? "w" : r.x + r.w - p.x <= band ? "e" : "";
  return ((v + h) || null) as Edge | null;
}
// 从按下时的范围 from 拖了 (dx, dy)：新的缩放与左上角
export function resizeBy(base: { w: number; h: number }, from: Rect, edge: Edge, dx: number, dy: number): { zoom: number; at: Point } {
  const zw = edge.includes("e") ? (from.w + dx) / base.w : edge.includes("w") ? (from.w - dx) / base.w : 0;
  const zh = edge.includes("s") ? (from.h + dy) / base.h : edge.includes("n") ? (from.h - dy) / base.h : 0;
  // 拖角时两个方向各算一个，取变得多的那个（只横着拖也能缩）
  const z0 = from.w / base.w;
  const z = zw && zh ? (Math.abs(zw - z0) >= Math.abs(zh - z0) ? zw : zh) : zw || zh;
  const zoom = clamp(z, ZOOM.min, ZOOM.max);
  const w = base.w * zoom,
    h = base.h * zoom;
  const x = edge.includes("w") ? from.x + from.w - w : edge.includes("e") ? from.x : from.x + (from.w - w) / 2;
  const y = edge.includes("n") ? from.y + from.h - h : edge.includes("s") ? from.y : from.y + (from.h - h) / 2;
  return { zoom, at: { x, y } };
}
export function resizePin(id: string, from: Rect, edge: Edge, dx: number, dy: number) {
  update(id, (p) => ({ ...p, ...resizeBy(p.base, from, edge, dx, dy) }));
  flash(id);
}
export function resetPin(id: string) {
  update(id, (p) => ({ ...p, zoom: 1 }));
  flash(id);
}
export const fadePin = (id: string, delta: number) => update(id, (p) => ({ ...p, opacity: clamp(p.opacity + delta, FADE.min, FADE.max) }));

const why = (e: unknown) => (e instanceof Error && e.message ? " · " + e.message : "");
export async function copyPin(id: string) {
  const p = find(id);
  if (!p) return;
  try {
    await osAsync().copyPng(p.path);
    notify("已复制这张图");
  } catch (e) {
    notify("没复制成" + why(e));
  }
}
export async function savePin(id: string) {
  const p = find(id);
  if (!p) return;
  try {
    const made = await saveImageItem(await readFile(p.path));
    if (made) notify(`已存进「${made.project.name}」第 ${made.item.n} 条`);
  } catch (e) {
    notify("没存成" + why(e));
  }
}
export async function saveAsPin(id: string) {
  const p = find(id);
  if (!p) return;
  try {
    const path = await osAsync().saveAs(imageName(p.path).replace(/^pin-\d+/, "钉图"));
    if (!path) return;
    await osAsync().writePng(await readFile(p.path), path);
    notify("已另存为 " + imageName(path));
  } catch (e) {
    notify("没存成" + why(e));
  }
}

// 钉住剪贴板里的图：只在用户点了「钉住剪贴板图片」时读剪贴板。放在指针所在屏的可见区里，指针在中间
export async function pinClipboard() {
  let path: string;
  try {
    path = pinPath(os().snipDir());
  } catch (e) {
    return notify("钉不了" + why(e));
  }
  const shot = await osAsync()
    .clipboardImage(path)
    .catch((e: unknown) => (notify("没读到剪贴板" + why(e)), undefined));
  if (shot === undefined) return;
  if (!shot) return notify("剪贴板里没有图片");
  const at = os().pointer();
  const screen = screenAt(screens(), at);
  const w = shot.pixels.w / screen.scale,
    h = shot.pixels.h / screen.scale;
  addPin(shot.path, clampRect({ x: at.x - w / 2, y: at.y - h / 2, w, h }, screen.visible));
}
