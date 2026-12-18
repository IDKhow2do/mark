/**
 * [INPUT]: 依赖 ink 的形状、样式（KINDS）、导出（renderPng）、外框与橡皮擦的命中（hitShape），pin 的钉图（addPin、pinPath），projects 的 saveImageItem（存进当前组），pick 的 picking / stop（截图前退出拾取）与 annotateShot（批注这张图），
 *           dock 的屏幕列表，geometry 的 screenAt / contains / clamp，design 的 INK，system 的 os()（指针、授权、截图目录）与 osAsync()（截屏、悬停读屏、写图、复制、另存为），
 *           ui 的 notify，NSH signal。
 * [OUTPUT]: 提供截图的状态与动作：session（这次截图：哪块屏、截下的 Snap、暂存目录）、snipping、sel（选区）、hoverRect（还没选时悬停吸附的窗口或控件）、
 *           shapes / drawing / typing（标注、正在画的一笔、正在打的字；edit 时是在改写好的第几段）、note（截图下方那一行批注）、tool（手里的工具或橡皮擦，Pick）、styles / DEFAULT_STYLES / styleOf / setStyle（每个工具各记各的样式、颜色、粗细与实心；换颜色、粗细、实心时刚画的那一笔若是这个工具画的也跟着换）、
 *           recent（最近用过的颜色）、menu / toggleMenu（开着二级菜单的工具）、busy（正在导出）、keyTick（要回键盘）、
 *           startSnip（pin 时为截图并钉住）/ closeSnip、snipHover / snipDown / snipDrag / snipUp（指针：选区外按下往那边拉大，选区里没拿工具连点两下复制）、nudge（方向键挪选区，⇧ 十倍）、undoInk / redoInk、canUndo / canRedo、
 *           commitText、pickTool、pinNow（右键或中键直接钉：没选时钉悬停吸附的那块）、finish（复制 / 存进当前组 / 另存为 / 钉在屏上 / 批注：带画的图成为当前组里的一条区域批注，单击选的控件照原样记位置与标识，框的问选区正中，接着开输入框）、snipEscape、pixelSize（选区的像素尺寸），
 *           以及纯函数 handlesOf / handleAt / growHandle / resizeBy / snapRect / clipTo（选区的把手、选区外按下抓哪条边或角、拖把手改大小、吸附到哪一级、夹进屏幕）。
 * [POS]: 截图（类似 PixPin）的状态机，不画界面（Snipping.tsx 画）。截下指针所在的那块屏，盖一层可选的冻结画面：
 *        悬停吸附窗口或控件，单击选它、拖动框一块；选好后可拖动、拖把手改大小、在选区外按下或拖（往那边拉大，画过的留着）、方向键微调；选中工具在选区里画（矢量，导出时才成像素），
 *        每个工具记着自己上次的样式（这次运行里一直记着），颜色不自动换；换样式、颜色、粗细、实心改的是刚画的那一笔与之后的笔（文字写完改带底也跟着换）；拿着文字工具点写好的字接着改；
 *        橡皮擦点中哪一笔删哪一笔、拖过去删一串；撤销重做按整张标注记，画、擦都是一步；
 *        复制（⌘C、回车或选区里双击）、存进当前组（成为一条 kind image 的批注）、另存为、钉在屏上、批注（下方那一行写了字就带着直接记下）；截图并钉住时选好就钉。
 *        Esc 先收二级菜单，再放弃打的字，再清掉批注一行，最后放弃截图。
 *        标注与选区都是全局 pt。截图前先退出拾取；截下的画面不含 Mark 自己（把手、钉住的图）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { imageName } from "./imagePath";
import { computed, signal, Storage } from "nsh";
import { INK, M } from "./design";
import { screens } from "./dock";
import { clamp, contains, screenAt, type Screen } from "./geometry";
import { hexOf, hitShape, hsvOf, KINDS, parseHex, renderPng, shapeBox, tracesPath, type Hsv, type Shape, type Style, type Tool } from "./ink";
import type { Point, Rect, Snap, Target } from "./os";
import { annotateShot, picking, stop } from "./pick";
import { addPin, pinPath } from "./pin";
import { saveImageItem } from "./projects";
import { os, osAsync } from "./system";
import { notify } from "./ui";

// pin：截图并钉住，选好一块就直接钉在屏上，不出工具条
export type Session = { screen: Screen; snap: Snap | null; dir: string; pin?: boolean };
export const session = signal<Session | null>(null);
export const snipping = () => !!session();
export const sel = signal<Rect | null>(null);
export const hoverRect = signal<Rect | null>(null);
// 悬停吸附到的那块是谁（读屏的结果）；单击选它时记下，批注时位置与标识照它写
let hoverTarget: Target | null = null;
let chosen: { rect: Rect; target: Target } | null = null;
export const shapes = signal<Shape[]>([]);
// 撤销与重做按「整张标注」记：画一笔、擦一笔都是一步
const past = signal<Shape[][]>([]);
const future = signal<Shape[][]>([]);
export const canUndo = () => past().length > 0;
export const canRedo = () => future().length > 0;
export const drawing = signal<Shape | null>(null);
// edit：改的是已经写好的第几段字（拿着文字工具点它）；那一段在屏上先藏起来，收下时原地换掉
export type Typing = { at: Point; text: string; edit?: number };
export const typing = signal<Typing | null>(null);
// 截图下方那一行批注：写了字，「批注」与回车就直接记成一条（带这句话）；没写字回车照旧复制
export const note = signal("");
// 手里拿的：六个画画的工具之一，或橡皮擦（点中哪一笔删哪一笔）
export type Pick = Tool | "eraser";
export const tool = signal<Pick | null>(null);
// 每个工具记着自己上次的样式、颜色与粗细（这次运行里一直记着，下次截图接着用）
export const DEFAULT_STYLES: Record<Tool, Style> = {
  shape: { kind: "rect", color: INK.colors[0]!, size: 1, fill: false },
  arrow: { kind: "single", color: INK.colors[0]!, size: 1, fill: false },
  pen: { kind: "pen", color: INK.colors[0]!, size: 1, fill: false },
  text: { kind: "plain", color: INK.colors[0]!, size: 1, fill: false },
  number: { kind: "solid", color: INK.colors[0]!, size: 1, fill: false },
  mosaic: { kind: "mosaic", color: INK.colors[0]!, size: 1, fill: false },
};
export const styles = signal<Record<Tool, Style>>(DEFAULT_STYLES);
// ---- 换样式改刚画的那一笔：最后一笔是这个工具画的，换样式（文字改带底、矩形改椭圆…）、颜色、粗细或实心时它一起换（一步撤销），之后的笔也用新样式 ----
// 一般是对刚画的不满意才去换。取色器拖动时同一次拖动只记一步
const RESTYLE = ["kind", "color", "size", "fill"] as const;
let restyling = false;
function restyleLast(t: Tool, patch: Partial<Style>, live = false) {
  const list = shapes();
  const last = list[list.length - 1];
  const keep = Object.fromEntries(RESTYLE.filter((k) => patch[k] !== undefined).map((k) => [k, patch[k]])) as Partial<Style>;
  if (!last || last.tool !== t || !Object.keys(keep).length) return;
  const was = { ...last, ...keep };
  // 编号在数字与字母间换：接着那一类往下数
  const letter = was.kind === "letter";
  if (t === "number" && letter !== (last.kind === "letter")) was.n = nextNumber(letter, list.slice(0, -1));
  const next = [...list.slice(0, -1), was];
  if (live && restyling) shapes.set(next);
  else change(next);
  restyling = live;
}
// 最近用过的颜色（新的在前，至多 INK.recent 个，不重复），所有工具共用；存在 Storage 里，下次打开 Mark 还在
export const recent = signal<string[]>([]);
const COLORS_KEY = "mark.snip.colors";
let colorsLoaded = false;
async function loadColors() {
  if (colorsLoaded) return;
  colorsLoaded = true;
  const raw = await Storage.getItem(COLORS_KEY).catch(() => null);
  try {
    const kept = (JSON.parse(raw ?? "{}") as { recent?: unknown }).recent;
    if (!Array.isArray(kept)) return;
    const ok = kept.map((c) => (typeof c === "string" ? parseHex(c) : null)).filter((c): c is string => !!c);
    recent.set([...new Set([...recent(), ...ok])].slice(0, INK.recent));
  } catch {
    // 坏了就当没有
  }
}
// 记进最近用过：放到最前，去掉重复的，超出的丢掉
export const remembered = (list: string[], c: string) => [c, ...list.filter((x) => x !== c)].slice(0, INK.recent);
function remember(c: string) {
  recent.set(remembered(recent(), c));
  void Storage.setItem(COLORS_KEY, JSON.stringify({ recent: recent() })).catch(() => undefined);
}
// 开着二级菜单的工具；Esc 先关它
export const menu = signal<Tool | null>(null);
// 自选颜色：开着取色器时是现在选的色相、饱和与明度（拖动时这个工具的颜色跟着变，实时看得到）；收起时才记进最近用过
export const picker = signal<Hsv | null>(null);
let pickedFrom = "";
export const busy = signal(false);
export const dragging = signal(false);
// 另存为窗口关了（取消）：截图层要回键盘
export const keyTick = signal(0);

// ---- 纯几何 ----
export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
const MIN = { w: 24, h: 16 }; // 吸附时太小的元素（一个字、一根线）不算，往外一级
const CLICK = 4; // 按下后挪不到它算单击；双击的两下也要离得这么近（两倍）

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
// 选区外按下：抓住朝指针那一侧的边或角（左上方就是左上角），选区往那边长到指针；在选区里为 null
export function growHandle(r: Rect, p: Point): Handle | null {
  const v = p.y < r.y ? "n" : p.y > r.y + r.h ? "s" : "";
  const h = p.x < r.x ? "w" : p.x > r.x + r.w ? "e" : "";
  return ((v + h) as Handle) || null;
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
  past.set([]);
  future.set([]);
  drawing.set(null);
  typing.set(null);
  note.set("");
  lastClick = null;
  tool.set(null);
  closeMenu();
  busy.set(false);
  dragging.set(false);
  drag = null;
  hoverTarget = null;
  chosen = null;
}
export async function startSnip(options: { pin?: boolean } = {}) {
  if (session()) return;
  if (picking()) stop();
  void loadColors();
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
  const mine: Session = { screen, snap: null, dir, pin: !!options.pin };
  session.set(mine);
  snipHover(at);
  try {
    const snap = await osAsync().snapScreen(at, dir);
    if (session() !== mine) return;
    session.set({ ...mine, snap });
    if (mine.pin && sel() && !drag) void finish("pin");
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
    if (session() === s && !sel() && !drag) {
      hoverRect.set(t ? snapRect(t, s.screen.frame) : s.screen.frame);
      hoverTarget = t;
    }
  }
  asking = false;
}

// ---- 指针：框选、挪、改大小、画 ----
type Drag =
  | { kind: "new"; from: Point }
  | { kind: "move"; from: Point; orig: Rect }
  | { kind: "resize"; handle: Handle; from: Point; orig: Rect }
  | { kind: "draw"; from: Point }
  | { kind: "erase"; from: Point; before: Shape[] };
let drag: Drag | null = null;
let moved = false;

// 改标注都经这里：先把改前的整张记进撤销
function change(next: Shape[], before = shapes()) {
  past.set([...past(), before]);
  future.set([]);
  shapes.set(next);
}
const push = (s: Shape) => change([...shapes(), s]);
// 编号接着同一类往下数（数字与字母各数各的）；擦掉中间的不回填
function nextNumber(letter: boolean, list = shapes()) {
  const same = list.filter((s) => s.tool === "number" && (s.kind === "letter") === letter);
  return Math.max(0, ...same.map((s) => s.n ?? 0)) + 1;
}
// 擦掉 p 下面最上面的那一笔
function eraseAt(p: Point): boolean {
  const i = hitShape(shapes(), p);
  if (i < 0) return false;
  shapes.set(shapes().filter((_, k) => k !== i));
  return true;
}
const frame = () => session()!.screen.frame;
const inScreen = (p: Point): Point => ({ x: clamp(p.x, frame().x, frame().x + frame().w), y: clamp(p.y, frame().y, frame().y + frame().h) });

export function snipDown(p: Point) {
  if (!session() || busy()) return;
  const menuWas = !!menu();
  closeMenu(); // 点到画面上：二级菜单收起，这一下在选区里照常画，在选区外只是收菜单
  if (typing()) return commitText(); // 点别处：先收下打的字
  moved = false;
  const r = sel();
  if (!r) return void (drag = { kind: "new", from: inScreen(p) });
  const h = handleAt(r, p);
  if (h) return void (drag = { kind: "resize", handle: h, from: p, orig: r });
  // 选区外按下：选区往那边长到这一点（按下就到），拖着接着改；画过的标注留着
  const out = growHandle(r, p);
  if (out) {
    if (menuWas) return;
    const q = inScreen(p);
    const grown = { x: Math.min(r.x, q.x), y: Math.min(r.y, q.y), w: 0, h: 0 };
    grown.w = Math.max(r.x + r.w, q.x) - grown.x;
    grown.h = Math.max(r.y + r.h, q.y) - grown.y;
    sel.set(grown);
    chosen = null;
    drag = { kind: "resize", handle: out, from: q, orig: grown };
    return;
  }
  const t = tool();
  if (t === "eraser") {
    const before = shapes();
    drag = { kind: "erase", from: p, before };
    eraseAt(p);
    return;
  }
  if (t) {
    const st = styles()[t];
    if (t === "text") return editText(p);
    if (t === "number") return push({ ...st, tool: t, points: [p], n: nextNumber(st.kind === "letter") });
    drag = { kind: "draw", from: p };
    drawing.set({ ...st, tool: t, points: [p] });
    return;
  }
  drag = { kind: "move", from: p, orig: r };
}
// 拿着文字工具点下：点在写好的一段字上就接着改它（字号、颜色跟着它），否则在这里新写一段
function editText(p: Point) {
  const list = shapes();
  const i = hitShape(list, p);
  const old = i >= 0 && list[i]!.tool === "text" ? list[i]! : null;
  if (!old) return typing.set({ at: p, text: "" });
  styles.set({ ...styles(), text: { kind: old.kind, color: old.color, size: old.size, fill: old.fill } });
  typing.set({ at: old.points[0]!, text: old.text ?? "", edit: i });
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
    case "erase":
      eraseAt(p);
      break;
    case "draw": {
      const now = drawing();
      if (!now) break;
      const q = inScreen(p);
      if (tracesPath(now)) {
        const last = now.points[now.points.length - 1]!;
        if (Math.hypot(q.x - last.x, q.y - last.y) >= 1.5) drawing.set({ ...now, points: [...now.points, q] });
      } else drawing.set({ ...now, points: [now.points[0]!, q] });
      break;
    }
  }
}
// 右键或中键：直接钉在屏上。已选好就钉选区；还没选就钉悬停吸附到的那块（什么都没吸附到不动，免得钉上整块屏）
export function pinNow() {
  if (!session() || busy() || drag) return;
  commitText();
  closeMenu();
  if (!sel()) {
    const h = hoverRect();
    if (!h) return;
    chosen = hoverTarget ? { rect: h, target: hoverTarget } : null;
    sel.set(h);
    hoverRect.set(null);
  }
  void finish("pin");
}

export function snipUp(p: Point) {
  const d = drag;
  drag = null;
  dragging.set(false);
  if (!d || !session()) return;
  if (d.kind === "new") {
    // 单击：选悬停吸附到的那块（还没读到就是整块屏）；框得太小当没框
    chosen = !moved && hoverRect() && hoverTarget ? { rect: hoverRect()!, target: hoverTarget } : null;
    if (!moved) sel.set(hoverRect() ?? frame());
    else if (sel() && (sel()!.w < CLICK || sel()!.h < CLICK)) sel.set(null);
    hoverRect.set(null);
    if (!sel()) snipHover(p);
    else if (session()!.pin && session()!.snap) void finish("pin");
    else if (!moved) clickAt(p);
    return;
  }
  // 选区里（没拿工具）连点两下：复制并收起，与回车一样
  if (d.kind === "move" && !moved && clickAt(p)) return void finish("copy");
  if (d.kind === "erase") {
    if (shapes() !== d.before) change(shapes(), d.before);
    return;
  }
  if (d.kind === "draw") {
    const s = drawing();
    drawing.set(null);
    if (!s) return;
    const b = shapeBox(s);
    const line = s.tool === "pen" || s.tool === "arrow" || s.kind === "line";
    if (moved && (line ? Math.hypot(b.w, b.h) >= 3 : b.w >= 3 && b.h >= 3)) push(s);
  }
}
// 记一下单击；这一下与上一下够快、够近就是双击（返回 true）
let lastClick: { at: Point; t: number } | null = null;
function clickAt(p: Point): boolean {
  const now = Date.now();
  const twice = !!lastClick && now - lastClick.t <= M.double && Math.hypot(p.x - lastClick.at.x, p.y - lastClick.at.y) <= 2 * CLICK;
  lastClick = twice ? null : { at: p, t: now };
  return twice;
}
// 方向键：挪选区 1pt，⇧ 10pt；不出这块屏
export function nudge(dx: number, dy: number) {
  const r = sel();
  if (!r || typing()) return;
  const f = frame();
  sel.set({ ...r, x: clamp(r.x + dx, f.x, f.x + f.w - r.w), y: clamp(r.y + dy, f.y, f.y + f.h - r.h) });
}

// ---- 标注 ----
// 点工具：拿起它，再点一次放下；橡皮擦也是
export function pickTool(t: Pick) {
  commitText();
  closeMenu();
  tool.set(tool() === t ? null : t);
}
// 点工具旁的 ⌄：拿起这个工具并开它的二级菜单，再点一次收起
export function toggleMenu(t: Tool) {
  commitText();
  tool.set(t);
  closeMenu(menu() === t ? null : t);
}
// 收起（或换）二级菜单：开着的取色器先收起，记下选的颜色
function closeMenu(next: Tool | null = null) {
  if (picker()) closePicker();
  menu.set(next);
}
// 点「自选」：开取色器（从这个工具现在的颜色开始），再点一次收起
export function togglePicker() {
  const t = menu();
  if (!t) return;
  if (picker()) return closePicker();
  pickedFrom = styles()[t].color;
  picker.set(hsvOf(parseHex(pickedFrom) ?? pickedFrom));
}
// 拖色块或色相条：这个工具的颜色跟着变（不记进最近用过，拖一下记一串没有用）
export function pickHsv(c: Hsv) {
  const t = menu();
  if (!t || !picker()) return;
  picker.set(c);
  styles.set({ ...styles(), [t]: { ...styles()[t], color: hexOf(c) } });
  restyleLast(t, { color: hexOf(c) }, true);
}
// 在十六进制框里回车：认得就用上并收起取色器，认不得返回 false（框里标红，接着改）
export function pickHex(text: string): boolean {
  const hex = parseHex(text);
  if (!hex || !menu() || !picker()) return false;
  pickHsv(hsvOf(hex));
  closePicker();
  return true;
}
// 收起取色器：颜色换过就记进最近用过（下次点一下就是它）
export function closePicker() {
  const t = menu();
  picker.set(null);
  restyling = false;
  if (t && styles()[t].color !== pickedFrom) remember(styles()[t].color);
}
// 改一个工具的样式（刚画的那一笔是它画的就一起改）；换了颜色记进最近用过
export function setStyle(t: Tool, patch: Partial<Style>) {
  if (patch.kind && !(KINDS[t] as readonly string[]).includes(patch.kind)) return;
  if (patch.color) picker.set(null); // 点了一个色块：取色器让位给它
  restyling = false;
  styles.set({ ...styles(), [t]: { ...styles()[t], ...patch } });
  restyleLast(t, patch);
  if (patch.color) remember(patch.color);
}
// 当前工具的样式（文字输入框跟着它）
export const styleOf = (t: Tool) => styles()[t];
export function commitText() {
  const t = typing();
  if (!t) return;
  typing.set(null);
  const made: Shape = { ...styles().text, tool: "text", points: [t.at], text: t.text };
  if (t.edit === undefined) return void (t.text.trim() && push(made));
  // 改的是写好的一段：原地换掉（删空就是擦掉），没改就不记一步
  const list = shapes();
  const old = list[t.edit];
  if (!old) return;
  if (!t.text.trim()) return change(list.filter((_, k) => k !== t.edit));
  if (JSON.stringify(old) !== JSON.stringify(made)) change(list.map((s, k) => (k === t.edit ? made : s)));
}
export function undoInk() {
  if (typing()) return typing.set(null);
  const back = past();
  if (!back.length) return;
  future.set([...future(), shapes()]);
  shapes.set(back[back.length - 1]!);
  past.set(back.slice(0, -1));
}
export function redoInk() {
  const ahead = future();
  if (!ahead.length) return;
  past.set([...past(), shapes()]);
  shapes.set(ahead[ahead.length - 1]!);
  future.set(ahead.slice(0, -1));
}

// Esc：先收起二级菜单，再放弃正在打的字（改写好的那段时原样留着），再清掉批注里写的，最后放弃这次截图
export function snipEscape(): boolean {
  if (!session()) return false;
  if (picker()) closePicker();
  else if (menu()) menu.set(null);
  else if (typing()) typing.set(null);
  else if (note()) note.set("");
  else closeSnip();
  return true;
}

// ---- 收尾：画成原分辨率的 PNG，复制、存进当前组、另存为或钉在屏上 ----
// mark：批注这张图，成为当前组里的一条区域批注；下方那一行写了字就带着它直接记下，没写才开输入框
export type Finish = "copy" | "save" | "saveAs" | "pin" | "mark";
const same = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
// 这块是谁：单击选的窗口或控件照原样；框的、挪过的问选区正中
async function targetOf(r: Rect): Promise<Target | null> {
  if (chosen && same(chosen.rect, r)) return chosen.target;
  return osAsync()
    .hitTest({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
    .catch(() => null);
}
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
    if (kind === "mark") {
      const said = note().trim();
      const target = await targetOf(r);
      const picture = await osAsync().writePng(bytes, s.snap.image.replace(/\.png$/, "-mark.png"));
      closeSnip();
      if (!target) {
        const made = await saveImageItem(bytes, said);
        return void (made && notify(`读不到这块的位置，存成了「${made.project.name}」第 ${made.item.n} 条图片`));
      }
      return annotateShot({ kind: "area", rect: r, area: r, target, png: bytes, picture: picture.path }, said);
    }
    if (kind === "saveAs") {
      const path = await osAsync().saveAs(`截图 ${stamp()}.png`);
      if (!path) return void keyTick.set(keyTick() + 1); // 取消：回到截图接着改
      closeSnip();
      await osAsync().writePng(bytes, path);
      return notify("已另存为 " + imageName(path));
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
