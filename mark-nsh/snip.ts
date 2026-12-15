/**
 * [INPUT]: 依赖 ink 的形状、导出（renderPng）与外框，pin 的钉图（addPin、pinPath），projects 的 saveImageItem（存进当前组），pick 的 picking / stop（截图前退出拾取），
 *           dock 的屏幕列表，geometry 的 screenAt / contains / clamp，design 的 INK，system 的 os()（指针、授权、截图目录）与 osAsync()（截屏、悬停读屏、写图、复制、另存为），
 *           ui 的 notify，NSH signal。
 * [OUTPUT]: 提供截图的状态与动作：session（这次截图：哪块屏、截下的 Snap、暂存目录）、snipping、sel（选区）、hoverRect（还没选时悬停吸附的窗口或控件）、
 *           shapes / drawing / typing（标注、正在画的一笔、正在打的字）、tool / color / size（工具、颜色、粗细）、busy（正在导出）、keyTick（要回键盘）、
 *           startSnip / closeSnip、snipHover / snipDown / snipDrag / snipUp（指针）、nudge（方向键挪选区，⇧ 十倍）、undoInk / redoInk、canUndo / canRedo、
 *           commitText、pickTool、finish（复制 / 存进当前组 / 另存为 / 钉在屏上）、snipEscape、pixelSize（选区的像素尺寸），
 *           以及纯函数 handlesOf / handleAt / resizeBy / snapRect / clipTo（选区的把手、拖把手改大小、吸附到哪一级、夹进屏幕）。
 * [POS]: 截图（类似 PixPin）的状态机，不画界面（Snipping.tsx 画）。截下指针所在的那块屏，盖一层可选的冻结画面：
 *        悬停吸附窗口或控件，单击选它、拖动框一块；选好后可拖动、拖把手改大小、方向键微调；选中工具在选区里画（矢量，导出时才成像素）；
 *        复制（⌘C 或回车）、存进当前组（成为一条 kind image 的批注）、另存为、钉在屏上；Esc 放弃。
 *        标注与选区都是全局 pt。截图前先退出拾取；截下的画面不含 Mark 自己（把手、钉住的图）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { computed, signal } from "nsh";
import { INK } from "./design";
import { screens } from "./dock";
import { clamp, contains, screenAt, type Screen } from "./geometry";
import { renderPng, shapeBox, type Shape, type Size, type Tool } from "./ink";
import type { Point, Rect, Snap, Target } from "./os";
import { picking, stop } from "./pick";
import { addPin, pinPath } from "./pin";
import { saveImageItem } from "./projects";
import { os, osAsync } from "./system";
import { notify } from "./ui";

export type Session = { screen: Screen; snap: Snap | null; dir: string };
export const session = signal<Session | null>(null);
export const snipping = () => !!session();
export const sel = signal<Rect | null>(null);
export const hoverRect = signal<Rect | null>(null);
export const shapes = signal<Shape[]>([]);
const undone = signal<Shape[]>([]);
export const canUndo = () => shapes().length > 0;
export const canRedo = () => undone().length > 0;
export const drawing = signal<Shape | null>(null);
export const typing = signal<{ at: Point; text: string } | null>(null);
export const tool = signal<Tool | null>(null);
export const color = signal<string>(INK.colors[0]!);
export const size = signal<Size>(1);
export const busy = signal(false);
export const dragging = signal(false);
// 另存为窗口关了（取消）：截图层要回键盘
export const keyTick = signal(0);

// ---- 纯几何 ----
export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
const MIN = { w: 24, h: 16 }; // 吸附时太小的元素（一个字、一根线）不算，往外一级
const CLICK = 4; // 按下后挪不到它算单击

export function handlesOf(r: Rect): { h: Handle; p: Point }[] {
  const [x0, x1, x2] = [r.x, r.x + r.w / 2, r.x + r.w];
  const [y0, y1, y2] = [r.y, r.y + r.h / 2, r.y + r.h];
  return [
    { h: "nw", p: { x: x0, y: y0 } },
    { h: "n", p: { x: x1, y: y0 } },
    { h: "ne", p: { x: x2, y: y0 } },
    { h: "e", p: { x: x2, y: y1 } },
    { h: "se", p: { x: x2, y: y2 } },
    { h: "s", p: { x: x1, y: y2 } },
    { h: "sw", p: { x: x0, y: y2 } },
    { h: "w", p: { x: x0, y: y1 } },
  ];
}
// 指针落在哪个把手上（离把手中心不到 slop）；不在为 null
export function handleAt(r: Rect, p: Point, slop = INK.handle): Handle | null {
  return handlesOf(r).find((k) => Math.abs(k.p.x - p.x) <= slop && Math.abs(k.p.y - p.y) <= slop)?.h ?? null;
}
// 拖把手改大小：只动把手那几条边；拖过对边就翻过来（宽高始终为正）
export function resizeBy(r: Rect, h: Handle, dx: number, dy: number): Rect {
  let [x0, y0, x1, y1] = [r.x, r.y, r.x + r.w, r.y + r.h];
  if (h.includes("w")) x0 += dx;
  if (h.includes("e")) x1 += dx;
  if (h.includes("n")) y0 += dy;
  if (h.includes("s")) y1 += dy;
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}
// r 与 frame 相交的部分；不相交为 null
export function clipTo(r: Rect, frame: Rect): Rect | null {
  const x0 = Math.max(r.x, frame.x),
    y0 = Math.max(r.y, frame.y);
  const x1 = Math.min(r.x + r.w, frame.x + frame.w),
    y1 = Math.min(r.y + r.h, frame.y + frame.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
// 悬停吸附到哪：从最深的元素往外，第一个够大的；都太小就是窗口；什么都没有（桌面）为整块屏
export function snapRect(t: Target, frame: Rect): Rect {
  const big = t.chain.find((e) => e.frame.w >= MIN.w && e.frame.h >= MIN.h)?.frame ?? t.window?.frame;
  return (big && clipTo(big, frame)) ?? frame;
}
const norm = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

export const pixelSize = computed(() => {
  const r = sel() ?? hoverRect();
  const s = session()?.snap?.scale ?? session()?.screen.scale ?? 1;
  return r ? `${Math.round(r.w * s)} × ${Math.round(r.h * s)}` : "";
});

// ---- 开始与结束 ----
function reset() {
  sel.set(null);
  hoverRect.set(null);
  shapes.set([]);
  undone.set([]);
  drawing.set(null);
  typing.set(null);
  tool.set(null);
  busy.set(false);
  dragging.set(false);
  drag = null;
}
export async function startSnip() {
  if (session()) return;
  if (picking()) stop();
  if (!os().permissions().screen) {
    notify("截图要先开「屏幕录制」授权");
    os().openPermissionSettings("screen");
    return;
  }
  let dir: string;
  try {
    dir = os().snipDir();
  } catch (e) {
    return notify("截不了图" + why(e));
  }
  const at = os().pointer();
  const screen = screenAt(screens(), at);
  reset();
  const mine: Session = { screen, snap: null, dir };
  session.set(mine);
  snipHover(at);
  try {
    const snap = await osAsync().snapScreen(at, dir);
    if (session() === mine) session.set({ ...mine, snap });
  } catch (e) {
    if (session() !== mine) return;
    closeSnip();
    notify("没截成" + why(e));
  }
}
export function closeSnip() {
  reset();
  session.set(null);
}
const why = (e: unknown) => (e instanceof Error && e.message ? " · " + e.message : "");

// ---- 悬停吸附：至多一个读屏在途，回来时指针已挪走就用最新的再问 ----
let asking = false;
let want: Point | null = null;
export function snipHover(p: Point) {
  if (sel() || drag || !session()) return;
  want = p;
  if (!asking) void ask();
}
async function ask() {
  asking = true;
  while (want) {
    const p = want;
    want = null;
    const s = session();
    if (!s) break;
    const t = await osAsync()
      .hitTest(p)
      .catch(() => null);
    if (session() === s && !sel() && !drag) hoverRect.set(t ? snapRect(t, s.screen.frame) : s.screen.frame);
  }
  asking = false;
}

// ---- 指针：框选、挪、改大小、画 ----
type Drag =
  | { kind: "new"; from: Point }
  | { kind: "move"; from: Point; orig: Rect }
  | { kind: "resize"; handle: Handle; from: Point; orig: Rect }
  | { kind: "draw"; from: Point };
let drag: Drag | null = null;
let moved = false;

function push(s: Shape) {
  shapes.set([...shapes(), s]);
  undone.set([]);
}
const frame = () => session()!.screen.frame;
const inScreen = (p: Point): Point => ({ x: clamp(p.x, frame().x, frame().x + frame().w), y: clamp(p.y, frame().y, frame().y + frame().h) });

export function snipDown(p: Point) {
  if (!session() || busy()) return;
  if (typing()) return commitText(); // 点别处：先收下打的字
  moved = false;
  const r = sel();
  if (!r) return void (drag = { kind: "new", from: inScreen(p) });
  const h = handleAt(r, p);
  if (h) return void (drag = { kind: "resize", handle: h, from: p, orig: r });
  const t = tool();
  if (t && contains(r, p)) {
    if (t === "text") return typing.set({ at: p, text: "" });
    if (t === "number") return push({ tool: t, color: color(), size: size(), points: [p], n: shapes().filter((s) => s.tool === "number").length + 1 });
    drag = { kind: "draw", from: p };
    drawing.set({ tool: t, color: color(), size: size(), points: [p] });
    return;
  }
  if (contains(r, p)) return void (drag = { kind: "move", from: p, orig: r });
  // 选区外、还没画东西：重新框
  if (!shapes().length) drag = { kind: "new", from: inScreen(p) };
}
export function snipDrag(p: Point) {
  const d = drag;
  if (!d) return;
  if (!moved && Math.hypot(p.x - d.from.x, p.y - d.from.y) < CLICK) return;
  moved = true;
  dragging.set(true);
  const f = frame();
  switch (d.kind) {
    case "new":
      hoverRect.set(null);
      sel.set(norm(d.from, inScreen(p)));
      break;
    case "move": {
      const x = clamp(d.orig.x + p.x - d.from.x, f.x, f.x + f.w - d.orig.w);
      const y = clamp(d.orig.y + p.y - d.from.y, f.y, f.y + f.h - d.orig.h);
      sel.set({ ...d.orig, x, y });
      break;
    }
    case "resize":
      sel.set(clipTo(resizeBy(d.orig, d.handle, p.x - d.from.x, p.y - d.from.y), f) ?? d.orig);
      break;
    case "draw": {
      const now = drawing();
      if (!now) break;
      const q = inScreen(p);
      if (now.tool === "pen" || now.tool === "marker") {
        const last = now.points[now.points.length - 1]!;
        if (Math.hypot(q.x - last.x, q.y - last.y) >= 1.5) drawing.set({ ...now, points: [...now.points, q] });
      } else drawing.set({ ...now, points: [now.points[0]!, q] });
      break;
    }
  }
}
export function snipUp(p: Point) {
  const d = drag;
  drag = null;
  dragging.set(false);
  if (!d || !session()) return;
  if (d.kind === "new") {
    // 单击：选悬停吸附到的那块（还没读到就是整块屏）；框得太小当没框
    if (!moved) sel.set(hoverRect() ?? frame());
    else if (sel() && (sel()!.w < CLICK || sel()!.h < CLICK)) sel.set(null);
    hoverRect.set(null);
    if (!sel()) snipHover(p);
    return;
  }
  if (d.kind === "draw") {
    const s = drawing();
    drawing.set(null);
    if (!s) return;
    const b = shapeBox(s);
    const line = s.tool === "pen" || s.tool === "marker" || s.tool === "arrow";
    if (moved && (line ? Math.hypot(b.w, b.h) >= 3 : b.w >= 3 && b.h >= 3)) push(s);
  }
}
// 方向键：挪选区 1pt，⇧ 10pt；不出这块屏
export function nudge(dx: number, dy: number) {
  const r = sel();
  if (!r || typing()) return;
  const f = frame();
  sel.set({ ...r, x: clamp(r.x + dx, f.x, f.x + f.w - r.w), y: clamp(r.y + dy, f.y, f.y + f.h - r.h) });
}

// ---- 标注 ----
export function pickTool(t: Tool) {
  commitText();
  tool.set(tool() === t ? null : t);
}
export function commitText() {
  const t = typing();
  if (!t) return;
  typing.set(null);
  if (t.text.trim()) push({ tool: "text", color: color(), size: size(), points: [t.at], text: t.text });
}
export function undoInk() {
  if (typing()) return typing.set(null);
  const all = shapes();
  if (!all.length) return;
  shapes.set(all.slice(0, -1));
  undone.set([...undone(), all[all.length - 1]!]);
}
export function redoInk() {
  const back = undone();
  if (!back.length) return;
  shapes.set([...shapes(), back[back.length - 1]!]);
  undone.set(back.slice(0, -1));
}

// Esc：先放弃正在打的字，再放弃这次截图
export function snipEscape(): boolean {
  if (!session()) return false;
  if (typing()) typing.set(null);
  else closeSnip();
  return true;
}

// ---- 收尾：画成原分辨率的 PNG，复制、存进当前组、另存为或钉在屏上 ----
export type Finish = "copy" | "save" | "saveAs" | "pin";
const stamp = () => {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`;
};
export async function finish(kind: Finish) {
  const s = session(),
    r = sel();
  if (!s || !r || busy()) return;
  if (!s.snap) return notify("还在截图，稍等一下");
  commitText();
  busy.set(true);
  try {
    const bytes = await renderPng(s.snap, r, shapes());
    if (kind === "saveAs") {
      const path = await osAsync().saveAs(`截图 ${stamp()}.png`);
      if (!path) return void keyTick.set(keyTick() + 1); // 取消：回到截图接着改
      closeSnip();
      await osAsync().writePng(bytes, path);
      return notify("已另存为 " + path.split("/").pop());
    }
    closeSnip();
    if (kind === "copy") {
      const out = s.snap.image.replace(/\.png$/, "-out.png");
      await osAsync().writePng(bytes, out);
      await osAsync().copyPng(out);
      notify("已复制截图");
    } else if (kind === "save") {
      const made = await saveImageItem(bytes);
      if (made) notify(`截图已存进「${made.project.name}」第 ${made.item.n} 条`);
    } else {
      const shot = await osAsync().writePng(bytes, pinPath(s.dir));
      addPin(shot.path, r);
    }
  } catch (e) {
    notify("没做成" + why(e));
  } finally {
    busy.set(false);
  }
}
