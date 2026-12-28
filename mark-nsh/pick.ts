/**
 * [INPUT]: 依赖 self 的 selfAt（Mark 自己的部件链）、system 的 osAsync()（悬停读屏、选区、识字，全在后台线程）
 *           与 os()（权限、指针）、scene 的现场冻结（catchScene / readScene / keepScene / dropScene）、
 *           projects 的 record / attachPaste / editSay / undoLast / addShots / pad、prompt 的 placeOf 与 roleName、
 *           geometry 的矩形工具、textsel 的选字规则、ui 的提示、面板与审阅下拉开关与「换粒度」提示看过，design 的时长，NSH signal。
 * [OUTPUT]: 提供 Draft、picking、textOn（文字开关）、access（有没有辅助功能授权）、hovered、box、draft、say、nudge（空回车的提醒）、pins、reading、
 *           adding（按着 ⇧：往开着的这一条里加元素）、groupable，
 *           whisper（框旁的一句话：正在识别、没读到字）、textLines（预读的屏上文字）、selecting（拖动中选中的字与每行高亮），
 *           以及 start、stop、annotateShot（截图里点「批注」：截下的图当一条区域批注，直接开输入框；截图下方已写了话就带着它直接记下）、toggleText、undo、hover、step（外框相同的几级一次跳过）、crumb / showsCrumb（换粒度后小签上露层级）、chosen、down、drag、up、save、needsWords、pasteShot、readArea、asArea、targetAt，
 *           和纯规则 stickiness（热区：不换、立刻换、停够再换）、usefulLevels / nextLevel（外框相同的几级算一级）、crumbOf（外一圈 › 这一圈 › 里一圈）。
 * [POS]: 拾取状态机。没有工具下拉，一套手势：单击选元素（↑↓ 或滚轮换粒度）、拖动框区域、⌥ 单击记位置、
 *        ⇧ 单击把元素加进开着的这一条（再点去掉）、⌘ 拖动从元素拉箭头到松手处（挪到这里，不写字也能记）；
 *        文字开关开着时拖动改为框文字（只有它与框区域冲突）：打开、悬停与按下时在后台预读指针下那扇窗口的字（每行带逐字分界，
 *        textsel 按它选字），拖动时从起点那个字到终点那个字按行高亮，松手即开输入框；还没读好就等它，没有就围着拖过的范围现读。
 *        没框到字时框留着，框旁说没读到并给「改成框区域」；识字中 Esc 作废一切。失败与提示都写在框旁，不靠把手旁的提示条。
 *        只认全局逻辑点；Stage 把本屏坐标换算后再调用。确认前的内容只在内存里，Esc 即丢。
 *        悬停至多一个读屏在途，指针走远的结果作废（最新者胜）；系统层的结果都要核对 epoch 才生效。
 *        高亮有热区：指针在当前元素外扩 M.slop 内不换到旁边或外层；退回外层容器或落在重叠元素上都要停够 M.dwell 才换，
 *        快速扫过列表间隙或偶发退回整窗时不闪爆；进到非重叠新元素足够深（M.slop 以上）立刻换；
 *        读屏失败或读到空都不收起高亮。单击选的就是看到的高亮（指针还在它的热区里时）。滑动动画归 Stage。
 *        指向 Mark 自己的批注记为 change-software，截图保留 Mark 的把手与面板。
 *        选中（单击、框完）的那一刻就冻结截图，确认才落盘，放弃即释放；不激活 Mark，前台始终是原应用。
 *        元素、区域与点必须写一句话才记下：回车时没写字只在输入框里提醒（nudge），Esc 连同冻结的截图一起丢掉。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { platform, signal } from "nsh";
import { M } from "./design";
import { bound, center, contains, grow, intersects, MOVE, same, union } from "./geometry";
import { partLetter } from "./overview";
import type { Element, Item, MoveTo, Point, Rect, Target, TextLine, TextRead } from "./os";
import { addShots, attachPaste, editSay, pad, record, undoLast } from "./projects";
import { placeOf, roleName } from "./prompt";
import { catchScene, dropScene, keepScene, readElement, readScene, type Scene } from "./scene";
import { selfAt } from "./self";
import { os, osAsync } from "./system";
import { readingOrder, selectText, type Selection } from "./textsel";
import { closeLibrary, closeReview, notify, stepTipSeen } from "./ui";

export type Draft = {
  kind: Exclude<Item["kind"], "image">;
  target: Target;
  rect: Rect; // 屏幕上框出来的范围（点为 1×1）
  area?: Rect;
  text?: string;
  ocr?: boolean; // text 是截图识别出来的，可能认错字
  point?: Point; // 选中整扇窗口（或几乎整扇）时点下的那一点
  click?: Point; // Windows 输入框的落点。只用于显示，不改变截图范围和写入项目的标注
  marks?: Rect[]; // 框文字：每行一段的高亮（选中的那些字），rect 是它们的外框
  scene?: Scene; // 选中那一刻冻结的现场（截图，区域另有框里的字与元素）；文字没有
  saved?: { path: string; n: number }; // 已经记下（粘贴图片时提前记）：回车只改说明
  images?: string[]; // 已附上的粘贴图片（shots/ 下的文件名）：输入框里一排缩略图
  targets?: Target[]; // ⇧ 单击合成一条的几个元素（两个以上）：rect 是它们的外框，target 是第一个
  moveTo?: MoveTo; // ⌘ 拖动：把这个元素挪到哪里
  // 从截图来的一条：png 是导出的图（带画上去的标注），记下时存成这条的细节图；picture 是它在暂存目录里的一份，输入框里先给人看
  png?: Uint8Array;
  picture?: string;
};
// 屏上留下的编号：合成一条的每个元素各一个（label 如 3a）；挪动的一条带箭头的终点
type Pin = { n: number; rect: Rect; kind: Draft["kind"]; label?: string; to?: Point };

export const picking = signal(false);
// 文字开关：开着时拖动 = 框文字，其余手势不变。退出拾取即关
export const textOn = signal(false);
// 指针下的元素链与当前粒度：level 0 最深，越大越粗
export const hovered = signal<{ target: Target; level: number } | null>(null);
// add：⇧ 按下，单击是往开着的这条里加一个元素；move：⌘ 按下，拖动是「把它挪到这里」
export const box = signal<{ from: Point; to: Point; add?: boolean; move?: boolean } | null>(null);
// 按住 ⇧ 且开着可以加元素的一条：输入框开着也接着悬停，单击加进这一条（Stage 按指针事件的修饰键设）
export const adding = signal(false);
export const draft = signal<Draft | null>(null);
export const say = signal("");
export const pins = signal<Pin[]>([]); // 本次拾取已确认的编号，退出即清
export const reading = signal(false);
// 就地的一句话：写在框旁（人正看着那儿），不弹到把手旁。busy 为正在识别；scene 在时给「改成框区域」，框留着
export type Whisper = { near: Rect; text: string; busy?: boolean; scene?: Scene };
export const whisper = signal<Whisper | null>(null);
// 框文字：预读好的屏上文字（指针下那扇窗口，按阅读顺序，每行带逐字分界）与拖动中选中的字
export type Layout = { rect: Rect; lines: TextLine[]; app?: string; when: number };
export const textLines = signal<Layout | null>(null);
export const selecting = signal<Selection | null>(null);

// 辅助功能授权：每次开始拾取时查一次；没开时悬停回来也按需复查（不轮询），开好后立刻收起提醒
export const access = signal(true);
let accessAt = 0; // 上次检查辅助功能授权的时间
let epoch = 0; // 退出或重来时作废还没回来的结果

// 丢掉开着的草稿：还没记下的，连同冻结的截图一起释放
function discard() {
  const d = draft();
  if (d && !d.saved) dropScene(d.scene);
  draft.set(null);
}
// 收起就地的一句话；它留着的现场没转成区域就释放
function hush() {
  const w = whisper();
  if (w?.scene) dropScene(w.scene);
  whisper.set(null);
}
function reset() {
  discard();
  hush();
  selecting.set(null);
  textLines.set(null);
  warming = null;
  unwait();
  hovered.set(null);
  box.set(null);
  draft.set(null);
  say.set("");
  reading.set(false);
}

// ---- 开始与退出 ----
// text：一开始就打开文字开关；selection：先读原应用的选区；keepPanel：项目面板与审阅下拉开着就留着（快捷键开始时），
// 它们也能被选中批注，这时不接指针
export async function start(options: { text?: boolean; selection?: boolean; keepPanel?: boolean } = {}) {
  if (!options.keepPanel) {
    closeLibrary();
    closeReview();
  }
  if (picking()) return;
  const at = ++epoch;
  reset();
  pins.set([]);
  textOn.set(!!options.text);
  // Mark 抢焦点之前先读原应用的选区（后台线程，界面不等）
  const wanted = options.selection || options.text;
  const selected = wanted ? await osAsync().selectedText().catch(() => null) : null;
  if (at !== epoch) return;
  const allowed = os().permissions();
  access.set(allowed.accessibility);
  accessAt = Date.now();
  picking.set(true);
  if (selected?.text.trim()) {
    const d = await textDraft(selected);
    if (at === epoch) draft.set(d);
    return;
  }
  if (!allowed.screen && options.text) notify("未开屏幕录制：先在原应用选中文字");
}

// 截图里点「批注」：截下的图（带画的标注）当作一条区域批注的图，直接开输入框（锚在选区上）。
// 不写字也能记：画上去的框与箭头就是说明（记作「见图」）；Esc 连同这条一起丢掉（还没记下，不留空条）；回车记下后退出拾取
// said：截图下方那一行已经写好的话，带着它直接记下，不再开输入框
export function annotateShot(d: Draft, said = "") {
  if (picking()) stop();
  epoch++;
  reset();
  pins.set([]);
  textOn.set(false);
  access.set(os().permissions().accessibility);
  accessAt = Date.now();
  picking.set(true);
  open(d);
  if (!said) return;
  say.set(said);
  save();
}
const SHOT_SAY = "见图";
async function keepShot(path: string, n: number, bytes: Uint8Array) {
  const name = `shots/${pad(n)}-crop.png`;
  try {
    await osAsync().writePng(bytes, `${path}/${name}`);
    addShots(path, n, [name]);
  } catch (e) {
    notify("截图没能存进这条" + (e instanceof Error && e.message ? " · " + e.message : ""));
  }
}

// 一次 Esc：退出拾取，丢掉未确认的输入与它冻结的截图；已确认的早已写进项目文件夹
export function stop() {
  if (!picking()) return;
  epoch++;
  reset();
  pins.set([]);
  textOn.set(false);
  picking.set(false);
}
// 文字开关：没在拾取就带着它开始；拾取中切换只影响之后的拖动，拖到一半的框与选到一半的字作废。
// 打开时就预读指针下那扇窗口的字
export function toggleText() {
  if (!picking()) return void start({ text: true });
  box.set(null);
  selecting.set(null);
  hush();
  textOn.set(!textOn());
  if (textOn()) warm(hovered()?.target);
}
// 撤销：删掉这次运行里最后记下的一条，连同屏上的编号；正开着的输入框若就是它，一并收起
export function undo() {
  const last = undoLast();
  if (!last) return notify("这次还没有记下的批注");
  pins.set(pins().filter((pin) => pin.n !== last.n));
  const d = draft();
  if (d?.saved && d.saved.path === last.path && d.saved.n === last.n) {
    draft.set(null);
    say.set("");
  }
  notify(`撤销了第 ${last.n} 条`);
}

async function textDraft(read: TextRead, fallback?: Rect): Promise<Draft> {
  const frames = read.lines.map((l) => l.frame);
  const rect = frames.length
    ? frames.reduce((a, b) => {
        const x = Math.min(a.x, b.x),
          y = Math.min(a.y, b.y);
        return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
      })
    : (fallback ?? { ...os().pointer(), w: 1, h: 1 });
  const ocr = read.source === "ocr" ? { ocr: true } : {};
  return { kind: "text", text: read.text, ...ocr, rect, area: rect, target: await targetAt(center(rect)) };
}

// ---- 悬停：最深元素，可沿链变粗变细 ----
// 指针下的元素链：先看是不是 Mark 自己的部件（组件树），不是再问系统层（后台线程，界面线程不等）
export const targetAt = async (p: Point): Promise<Target> => (await selfAt(p)) ?? osAsync().hitTest(p);
// 指向 Mark 自己的界面：最深元素带组件名
const isMark = (t: Target) => !!t.chain[0]?.component;
// 输入框画在拾取层上，面板在它上面会挡住；一出现输入框就收起面板。换掉的草稿若还没记下，一并丢掉
function open(d: Draft) {
  closeLibrary();
  closeReview();
  discard();
  hush();
  nudge.set(false);
  draft.set(d);
}

const sameElement = (a: Element, b: Element) =>
  a.role === b.role && a.frame.x === b.frame.x && a.frame.y === b.frame.y && a.frame.w === b.frame.w && a.frame.h === b.frame.h;
// 同一时刻至多一个读屏在途；回来时指针若已走远，结果作废，改用最新位置再问一次（最新者胜）
let latest: Point | null = null;
let inFlight = false;
let shownAt: Point | null = null; // 现在的悬停结果是在哪一点读到的
// 能往里加元素的一条：还没记下的元素批注（不是整扇窗口的点、不是挪动）
export const groupable = (d: Draft | null): d is Draft => !!d && d.kind === "element" && !d.saved && !d.point && !d.moveTo;
const hovering = () => picking() && !box() && (!draft() || (adding() && groupable(draft())));
export function hover(p: Point) {
  if (!hovering()) return;
  latest = p;
  if (!inFlight) void pump();
}
async function pump() {
  inFlight = true;
  while (latest) {
    const p = latest;
    latest = null;
    const at = epoch;
    let target: Target;
    try {
      target = await targetAt(p);
    } catch {
      notify("读不到指针下的元素");
      continue;
    }
    if (at !== epoch || !hovering()) continue;
    // 拾取中去系统设置开了辅助功能：拿到深层元素链或间隔够久时复查，已开就立刻收起提醒
    if (!access() && ((!isMark(target) && target.chain.length > 1) || Date.now() - accessAt >= 500)) {
      accessAt = Date.now();
      if (os().permissions().accessibility) access.set(true);
    }
    // 过时：指针已离开这次结果的最深元素，或指针仍在移动且结果只是包着当前高亮的外层容器，丢掉，等下一轮
    if (latest) {
      const deepest = target.chain[0];
      if (!deepest || !contains(deepest.frame, latest)) continue;
      const before = hovered();
      if (before && isAncestorOf(before, deepest)) continue;
    }
    shownAt = p;
    show(target, p);
    if (textOn()) warm(target);
  }
  inFlight = false;
}
// 同一控件上保留手动选择的范围。Windows 的很多控件共享同一个大容器，
// 当指针移到另一个控件时恢复最细一级，避免整窗高亮把新目标一直盖住。
function levelIn(target: Target, before: Hovered | null) {
  if (!before || before.level === 0) return 0;
  if (platform.os === "windows" && (!target.chain[0] || !sameElement(target.chain[0], before.target.chain[0]!))) return 0;
  const kept = target.chain.findIndex((e) => sameElement(e, before.target.chain[before.level]!));
  return kept > 0 && usefulLevels(target.chain).includes(kept) ? kept : 0;
}

// ---- 热区：高亮不在控件边缘来回闪，扫过间隙与偶发退回外层容器也不炸框 ----
// 指针还在当前元素外扩 M.slop 的范围里，换到旁边或外层的元素不算数；退回外层容器（包住当前元素或在其祖先链里）
// 即使离开热区也要停够 M.dwell 才换，避免扫过列表/段落间隙时闪成整窗或整个滚动区；
// 进到非重叠新元素里足够深（离四边都超过 M.slop）立刻换，重叠元素或贴边进里层则停够 M.dwell 才换。
// 读屏失败、结果为空都不收起高亮，除非指针已走出热区
type Hovered = { target: Target; level: number };
const lit = (h: Hovered) => h.target.chain[h.level]!;
const deep = (r: Rect, p: Point) =>
  p.x - r.x > M.slop && r.x + r.w - p.x > M.slop && p.y - r.y > M.slop && r.y + r.h - p.y > M.slop;
const encloses = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
// el 是不是当前高亮的外层容器（包住当前外框，或在当前元素链的更外一级）
const isAncestorOf = (before: Hovered, el: Element) =>
  !same(lit(before).frame, el.frame) &&
  (encloses(el.frame, lit(before).frame) || before.target.chain.slice(before.level + 1).some((e) => sameElement(e, el)));
let waiting: { next: Hovered; timer: ReturnType<typeof setTimeout> } | null = null;
function unwait() {
  if (waiting) clearTimeout(waiting.timer);
  waiting = null;
}
export type Move = "keep" | "now" | "dwell";
// 纯规则：当前高亮 now、新结果 next、指针 p（outer 为 next 是 now 的外层容器），决定不换、立刻换还是停够再换
export function stickiness(now: Rect | null, next: Rect | null, p: Point, outer = false): Move {
  if (!now) return next ? "now" : "keep";
  const hot = contains(grow(now, M.slop), p);
  if (!next) return hot ? "keep" : "now";
  if (same(now, next)) return "keep";
  // 退回外层容器：热区里忽略；离开热区也要停够 M.dwell 才放大，不因扫过间隙或偶发退回整窗而闪爆
  if (outer || encloses(next, now)) return hot ? "keep" : "dwell";
  // 热区里换到非子元素（旁边或重叠兄弟）：贴边不算数，重叠则停够再换，防止逐帧来回跳
  if (hot && !encloses(now, next)) return deep(next, p) ? "dwell" : "keep";
  if (deep(next, p)) return "now";
  return "dwell";
}
function show(target: Target, p: Point) {
  const before = hovered();
  const next = target.chain.length ? { target, level: levelIn(target, before) } : null;
  const outer = !!(before && next && isAncestorOf(before, lit(next)));
  const move = stickiness(before && lit(before).frame, next && lit(next).frame, p, outer);
  if (move === "keep") {
    unwait();
    // 同一个元素：换成新读到的链（祖先可能更全），粒度照旧，不触发重绘
    if (before && next && sameElement(lit(before), lit(next)) && (before.level !== next.level || before.target.chain.length !== target.chain.length))
      hovered.set(next);
    return;
  }
  if (move === "now" || !next) {
    unwait();
    return hovered.set(next);
  }
  // 停够再换：同一个候选继续等，不重新计时
  if (waiting && sameElement(lit(waiting.next), lit(next))) return void (waiting.next = next);
  unwait();
  const at = epoch;
  const timer = setTimeout(() => {
    const w = waiting;
    waiting = null;
    if (w && at === epoch && hovering()) hovered.set(w.next);
  }, M.dwell);
  waiting = { next, timer };
}
// ---- 粒度：外框相同的几级算一级 ----
// 按钮与它里面一样大的文字、窗口与铺满它的内容区，换过去高亮不动，按 ↑↓ 像没反应。
// 有用的粒度是每一段外框相同的几级里最外层的那个（元素名更像人说的「按钮」「窗口」），由里到外排。
// Windows UIA 的同一条边有时因缩放取整相差一个逻辑点。
function sameRange(a: Rect, b: Rect, windows = platform.os === "windows") {
  if (!windows) return same(a, b);
  return Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 &&
    Math.abs(a.x + a.w - b.x - b.w) <= 1 && Math.abs(a.y + a.h - b.y - b.h) <= 1;
}
export function usefulLevels(chain: readonly Element[], windows = platform.os === "windows"): number[] {
  return chain.flatMap((e, i) => (chain[i + 1] && sameRange(chain[i + 1]!.frame, e.frame, windows) ? [] : [i]));
}
// 从 level 往外（+1）或往里（-1）换到外框不同的下一级；没有就 null
export function nextLevel(chain: readonly Element[], level: number, delta: 1 | -1): number | null {
  const here = chain[level]!.frame;
  const levels = usefulLevels(chain).filter((l) => (delta > 0 ? l > level : l < level) && !sameRange(chain[l]!.frame, here));
  return (delta > 0 ? levels[0] : levels.at(-1)) ?? null;
}
// 换粒度后小签上的层级：外一圈、这一圈、里一圈（至多三级，没有的不写），只写角色名
export function crumbOf(chain: readonly Element[], level: number) {
  const levels = usefulLevels(chain);
  const at = levels.findIndex((l) => l >= level);
  const name = (i: number) => (levels[i] === undefined ? null : roleName(chain[levels[i]!]!.role));
  return { outer: name(at + 1), here: roleName(chain[level]!.role), inner: name(at - 1) };
}
// 换粒度后小签上露出层级，M.crumb 后淡回元素名。记的是那一刻指针下最深的元素，指针换到别的元素就不再露
export const crumb = signal<Element | null>(null);
export const showsCrumb = (t: Target) => {
  const c = crumb();
  return !!c && !!t.chain[0] && sameElement(c, t.chain[0]);
};
let crumbTimer: number | undefined;

// +1 变粗（往窗口方向），-1 变细；外框相同的几级一次跳过
export function step(delta: 1 | -1) {
  const h = hovered();
  if (!h || !hovering()) return;
  const level = nextLevel(h.target.chain, h.level, delta);
  if (level === null) return;
  unwait();
  hovered.set({ ...h, level });
  stepTipSeen();
  crumb.set(h.target.chain[0] ?? null);
  clearTimeout(crumbTimer);
  crumbTimer = setTimeout(() => crumb.set(null), M.crumb);
}
export const chosen = () => {
  const h = hovered();
  return h ? h.target.chain[h.level]! : null;
};

// ---- 按下、拖动、松开（全局点） ----
// how：按下时的修饰键。⇧ 且开着可加元素的一条 = 往里加（输入框与写了的字都留着）；⌘ = 拖动挪到
export function down(p: Point, how: { shift?: boolean; move?: boolean } = {}) {
  if (!picking() || reading()) return;
  hush();
  const add = !!how.shift && groupable(draft());
  if (draft() && !add) {
    if (say().trim()) {
      notify("回车记下这条，Esc 放弃");
      return;
    }
    discard();
  }
  box.set({ from: p, to: p, ...(add ? { add } : {}), ...(how.move && !add ? { move: true } : {}) });
  if (textOn()) {
    const h = hovered();
    if (h && contains(h.target.window?.frame ?? { x: 0, y: 0, w: 0, h: 0 }, p)) warm(h.target);
  }
}
export function drag(p: Point) {
  const b = box();
  if (!b) return;
  box.set({ ...b, to: p });
  // 框文字：字已读好就按字高亮，像在原生文本里选字；还没读好时只画框
  if (textOn()) {
    const l = layoutAt(b.from);
    selecting.set(l ? selectIn(l, b.from, p) : null);
  }
}
// 横着划一道时按一行字处理（字还没读好时画的框）
export const textBox = (r: Rect): Rect => (r.h < 8 ? { ...r, y: r.y + r.h / 2 - 12, h: 24 } : r);

// ---- 框文字：预读指针下那扇窗口的字，拖动时按字选 ----
// fresh：预读的字多久内算新（悬停时过期就重读；内容在变的窗口也不会差太久）；
// slop：拖过的范围外扩这么多碰不到任何一行就算没框到字；reach：没有预读时，围着拖过的范围上下各多读这么高（够一行大字）
const TEXT = { fresh: 2500, slop: 6, reach: 36 };
let warming: { rect: Rect; done: Promise<Layout | null> } | null = null;
let warmTick = 0;
// 读一扇窗口（Mark 自己的不读：截图本就不含 Mark）。同一扇在读或刚读过就不再读；后发的结果才生效
function warm(target: Target | null | undefined) {
  const rect = target && !isMark(target) ? target.window?.frame : undefined;
  if (!rect || !textOn()) return;
  if (warming && same(warming.rect, rect)) return;
  const have = textLines();
  if (have && same(have.rect, rect) && Date.now() - have.when < TEXT.fresh) return;
  warming = { rect, done: readLayout(rect, target?.app?.name) };
}
function readLayout(rect: Rect, app?: string): Promise<Layout | null> {
  const at = epoch,
    tick = ++warmTick;
  return osAsync()
    .textLayout(rect)
    .then(
      (read): Layout => ({ rect, lines: readingOrder(read.lines.filter((l) => l.text.trim())), app, when: Date.now() }),
      () => null,
    )
    .then((l) => {
      if (at !== epoch) return null;
      if (warming && same(warming.rect, rect) && tick === warmTick) warming = null;
      if (l && tick === warmTick) textLines.set(l);
      return l;
    });
}
// 盖住这一点的预读结果
const layoutAt = (p: Point) => {
  const l = textLines();
  return l && contains(l.rect, p) ? l : null;
};
// 从 a 拖到 b 选中的字。只看拖过的范围碰到的那些行：空白处拖不会选到远处的字
const NONE: Selection = { text: "", fragments: [] };
function selectIn(l: Layout, a: Point, b: Point): Selection {
  const reach = grow(union(a, b), TEXT.slop);
  const near = l.lines.filter((x) => intersects(x.frame, reach));
  return near.length ? selectText(near, a, b) : NONE;
}
// 松手时要用的字：预读好的；正在读盖住起点的那扇就等它；都没有就围着拖过的范围现读一块
async function layoutFor(from: Point, r: Rect): Promise<Layout | null> {
  if (warming && contains(warming.rect, from)) {
    const l = await warming.done;
    if (l) return l;
  }
  const ready = layoutAt(from);
  if (ready) return ready;
  const around = grow(r, TEXT.slop, TEXT.reach);
  return readLayout(around);
}
// 框文字松手：框留着显示「正在识别」，读到字就开输入框（带着原文与每行的高亮），没读到就就地说，并给「改成框区域」
async function pickText(from: Point, to: Point, r: Rect, at: number) {
  const ready = layoutAt(from);
  let l = ready && !(warming && contains(warming.rect, from)) ? ready : null;
  if (!l) {
    reading.set(true);
    whisper.set({ near: textBox(r), text: "正在识别文字…", busy: true });
    l = await layoutFor(from, r).catch(() => null);
    if (at !== epoch) return;
    reading.set(false);
    whisper.set(null);
  }
  const sel = l ? selectIn(l, from, to) : NONE;
  selecting.set(null);
  const rect = bound(sel.fragments);
  if (!sel.text || !rect) return missed(r, at);
  const target = await targetAt(center(rect)).catch(() => null);
  if (at !== epoch || !target) return;
  open({ kind: "text", text: sel.text, ocr: true, rect, area: rect, marks: sel.fragments, target }); // 屏上字的排布只来自识字
}
// 没框到字：框留着（冻结这一刻的现场，转成区域时用），框旁说没读到
function missed(r: Rect, at: number) {
  if (at !== epoch) return;
  hush();
  whisper.set({ near: r, text: "没有读到文字", scene: catchScene(center(r), false) });
}
// 「改成框区域」：用刚才那个框和那一刻的现场记成区域批注
export async function asArea() {
  const w = whisper();
  if (!w?.scene) return;
  whisper.set(null);
  const at = epoch;
  const target = await targetAt(center(w.near)).catch(() => null);
  if (at !== epoch || !target) return dropScene(w.scene);
  readScene(w.scene, w.near);
  open({ kind: "area", rect: w.near, area: w.near, target, scene: w.scene });
}

// 松开：拖过的按文字开关框文字或框区域；没拖的是单击，⌥ 单击记位置，否则选元素（读不到元素时也记位置）。
// 选中这一刻先冻结截图，再去读元素：读屏慢的应用也不会让截图晚于用户看到的画面
export async function up(p: Point, alt = false) {
  const b = box();
  if (!b) return;
  box.set(null);
  const r = union(b.from, p);
  const dragged = Math.max(r.w, r.h) >= MOVE;
  const at = epoch;
  if (b.add) return dragged ? undefined : addPart(p, at);
  if (b.move && dragged) return pickMove(b.from, p, at);
  if (dragged && textOn()) return pickText(b.from, p, r, at);
  selecting.set(null);
  const focus = dragged ? center(r) : p;
  // 悬停已跟上指针（没有在途或待问的读屏）且仍覆盖点下位置时沿用它；
  // 否则重新取点下的元素，调粗过的粒度照 levelIn 沿用。快速点击不会拿到上一处的旧结果
  // 「跟上」= 没有在途或待问的读屏，且结果就是在点下处附近读到的（指针移过来的事件可能没送到）
  const h = hovered();
  const settled = !inFlight && !latest && !!shownAt && Math.hypot(shownAt.x - p.x, shownAt.y - p.y) <= MOVE;
  // 看到什么选什么：指针在高亮的热区里（还没换到旁边的元素）就选高亮的那个
  const kept = !dragged && h && settled && contains(grow(lit(h).frame, M.slop), p) ? h : null;
  // 批注 Mark 自己时截图要留下把手与面板
  const own = kept ? isMark(kept.target) : !!(await selfAt(focus).catch(() => null));
  const scene = catchScene(focus, own);
  if (dragged) {
    const target = await targetAt(focus).catch(() => null);
    if (at !== epoch || !target) return dropScene(scene);
    readScene(scene, r);
    return open({ kind: "area", rect: r, area: r, target, scene });
  }
  const again = kept ? null : await targetAt(p).catch(() => null);
  const fresh = kept ?? { target: again, level: again ? levelIn(again, h) : 0 };
  if (at !== epoch || !fresh.target) return dropScene(scene);
  const element = !alt ? fresh.target.chain[fresh.level] : undefined;
  if (element) {
    const target = { ...fresh.target, chain: fresh.target.chain.slice(fresh.level) };
    const point = wholeWindow(element, target) ? { point: { x: Math.round(p.x), y: Math.round(p.y) } } : {};
    readElement(scene, element, "point" in point);
    open({ kind: "element", rect: element.frame, target, scene, ...point, ...(platform.os === "windows" ? { click: p } : {}) });
  } else {
    const target = fresh.target;
    const point = { x: Math.round(p.x), y: Math.round(p.y), w: 1, h: 1 };
    open({ kind: "point", rect: point, area: point, target, scene });
  }
  unwait();
  hovered.set(null);
}

// 看到的高亮（指针在它的热区里、读屏已跟上时）；否则现读点下的元素，调粗过的粒度照 levelIn 沿用
async function seen(p: Point): Promise<Hovered | null> {
  const h = hovered();
  const settled = !inFlight && !latest && !!shownAt && Math.hypot(shownAt.x - p.x, shownAt.y - p.y) <= MOVE;
  if (h && settled && contains(grow(lit(h).frame, M.slop), p)) return h;
  const again = await targetAt(p).catch(() => null);
  return again ? { target: again, level: levelIn(again, h) } : null;
}
const sameTarget = (a: Target, b: Target) => !!a.chain[0] && !!b.chain[0] && sameElement(a.chain[0], b.chain[0]);

// ⇧ 单击：把看到的元素加进开着的这一条（再点一次已在里面的就去掉）；外框随之变，输入框与写了的字都留着
async function addPart(p: Point, at: number) {
  const pick = await seen(p);
  const d = draft();
  if (at !== epoch || !pick || !groupable(d)) return;
  const element = pick.target.chain[pick.level];
  if (!element || element.role === "AXWindow" || element.role === "Window") return;
  const part = { ...pick.target, chain: pick.target.chain.slice(pick.level) };
  const before = d.targets ?? [d.target];
  const parts = before.some((t) => sameTarget(t, part)) ? before.filter((t) => !sameTarget(t, part)) : [...before, part];
  if (!parts.length) return;
  const rect = bound(parts.map((t) => t.chain[0]!.frame))!;
  draft.set({ ...d, target: parts[0]!, rect, targets: parts.length > 1 ? parts : undefined, ...(d.click ? { click: p } : {}) });
}

// ⌘ 拖动：从起点的元素拉一根箭头到松手处，记成「把它挪到这里」；松手处最深的元素说明挪到谁上面
async function pickMove(from: Point, to: Point, at: number) {
  const scene = catchScene(from, false);
  const [pick, there] = await Promise.all([seen(from), targetAt(to).catch(() => null)]);
  if (at !== epoch || !pick) return dropScene(scene);
  const element = pick.target.chain[pick.level];
  if (!element) return dropScene(scene);
  const target = { ...pick.target, chain: pick.target.chain.slice(pick.level) };
  const onto = there?.chain.find((e) => !contains(element.frame, center(e.frame)) || e.frame.w * e.frame.h > element.frame.w * element.frame.h);
  const moveTo: MoveTo = { from: element.frame, to: { x: Math.round(to.x), y: Math.round(to.y) }, ...(onto ? { onto } : {}) };
  readElement(scene, element, false);
  open({ kind: "element", rect: element.frame, target, scene, moveTo });
  unwait();
  hovered.set(null);
}

// 选中的是整扇窗口，或盖住窗口 WHOLE 以上：范围说明不了位置，另记点下处
const WHOLE = 0.8;
function wholeWindow(e: Element, t: Target) {
  const win = t.window?.frame;
  if (e.role === "Window") return true;
  if (!win || win.w <= 0 || win.h <= 0) return false;
  return e.role === "AXWindow" || e.frame.w * e.frame.h >= WHOLE * win.w * win.h;
}

// 读框里的字（区域转文字）：失败与没读到都写在框旁
async function readInto(rect: Rect, at: number) {
  reading.set(true);
  let read: TextRead | undefined;
  let failed = "";
  try {
    read = await osAsync().readText(rect);
  } catch (e) {
    failed = "没能识别文字" + (e instanceof Error && e.message ? " · " + e.message : "");
  }
  if (at !== epoch) return;
  reading.set(false);
  if (!read?.text.trim()) return whisper.set({ near: rect, text: failed || "没有读到文字" });
  const d = await textDraft(read, rect);
  if (at === epoch) open(d);
}
// 框成了区域但其实想要文字：就地转成文字，已写的批注保留
export function readArea() {
  const d = draft();
  if (d?.kind === "area") void readInto(d.rect, epoch);
}

// ---- 确认：写进当前项目，再把冻结的截图切图落盘 ----
// 把草稿记进当前项目：拿到编号、留下编号标记，后台切图、补写框里的字与元素。已记过的直接返回
function commit(d: Draft): Draft["saved"] {
  if (d.saved) return d.saved;
  const place = placeOf(d);
  const saved = record({
    ...(isMark(d.target) ? { intent: "change-software" as const } : {}),
    kind: d.kind,
    say: say().trim() || (d.png ? SHOT_SAY : ""),
    target: d.target,
    area: d.area,
    ...(d.point ? { point: d.point } : {}),
    ...(d.targets ? { targets: d.targets } : {}),
    ...(d.moveTo ? { moveTo: d.moveTo } : {}),
    text: d.text ?? partsText(d),
    ...(d.ocr ? { ocr: true } : {}),
    ...(place ? { place } : {}),
    shots: [],
    at: new Date().toISOString(),
  });
  if (!saved) return undefined;
  const { project, item } = saved;
  const marks = d.targets
    ? d.targets.map((t, k) => ({ n: item.n, rect: t.chain[0]!.frame, kind: d.kind, label: `${item.n}${partLetter(k)}` }))
    : [{ n: item.n, rect: d.rect, kind: d.kind, ...(d.moveTo ? { to: d.moveTo.to } : {}) }];
  pins.set([...pins(), ...marks]);
  // 文字只存原文不截图；没有屏幕录制权限时冻结不了，只记位置。切图在后台，界面不等
  if (d.scene) void keepScene(d.scene, project.path, item.n, d);
  if (d.png) void keepShot(project.path, item.n, d.png);
  return { path: project.path, n: item.n };
}
// 合成一条的可搜文字：各元素上的字（界面树的值或名字），一行一个
function partsText(d: Draft) {
  if (!d.targets) return undefined;
  const words = d.targets.map((t) => (t.chain[0]?.value || t.chain[0]?.label || "").trim()).filter(Boolean);
  return words.length ? words.join("\n") : undefined;
}
// 元素、区域与点要写一句话才记下（文字自带原文，粘贴过图的已经记下；挪动的箭头本身就是要求）
export const needsWords = (d: Draft) => d.kind !== "text" && !d.saved && !d.moveTo && !d.png;
// 挪动没写字时记下的话
const MOVE_SAY = "把它挪到箭头指的地方";
// 没写字就回车：输入框的占位字换成「先写一句」并描朱红边；一打字（Composer）或换一条（open）就恢复
export const nudge = signal(false);
export function save() {
  const d = draft();
  if (!d) return;
  // 提示就写在输入框里（人正看着它），不弹到把手旁的提示条
  if (needsWords(d) && !say().trim()) return nudge.set(true);
  if (!say().trim() && d.moveTo) say.set(MOVE_SAY);
  if (d.saved) editSay(d.saved.path, d.saved.n, say());
  else if (!commit(d)) return;
  draft.set(null);
  say.set("");
  // 从截图来的：记下即回到原来的样子（不接着拾取）
  if (d.png) stop();
}
// 在输入框里粘贴图片：这条现在就记下（已记下的接着附），图存成 shots/NNN-paste[-k].png，输入框留着接着写。
// 返回存成的文件名（输入框据此在光标处插入「[图片 #k]」）；剪贴板里没有图片时为 null
export async function pasteShot(): Promise<string | null> {
  const d = draft();
  if (!d) return null;
  const saved = d.saved ?? commit(d);
  if (!saved) return null;
  if (draft() === d && !d.saved) draft.set({ ...d, saved });
  const shot = await attachPaste(saved.path, saved.n);
  const now = draft();
  if (shot && now?.saved?.n === saved.n && now.saved.path === saved.path) draft.set({ ...now, images: [...(now.images ?? []), shot] });
  notify(shot ? `第 ${saved.n} 条已记下，图片附上了` : "剪贴板里没有图片");
  return shot;
}

