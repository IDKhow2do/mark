/**
 * [INPUT]: 依赖 system 的 os()（权限、释放冻结、读条目）与 osAsync()（冻结整屏、写图、框里的字与元素），overview 的分组与取舍规则，
 *           projects 的 amend / pad，geometry 的 clampRect / union，ui 的提示。
 * [OUTPUT]: 提供 Scene、catchScene（选中那一刻冻结现场）、readScene（区域：同时读框里的字与元素）、readElement（元素：读它上面的字），
 *           keepScene（确认后按画面挑或新写底图、写细节图与必要时的全貌图，补写字（截图识别的另标 ocr）与元素，重画概览）、dropScene（放弃即释放）、shotRects（切哪里）。
 * [POS]: 拾取的「现场」。截图在点下或框完的那一刻就冻结在内存里，之后输入框出现、键盘焦点与前台怎么变都不影响；
 *        确认才写进项目文件夹（同一扇窗口同一画面一张 overview-<k>.png，小范围另有 NNN-crop.png，框挤时另有 NNN-context.png），
 *        放弃（Esc、点别处、换成框文字）即释放。哪几条算同一扇窗口、要不要细节图与全貌图由 overview.ts 定。
 *        pick.ts 负责何时抓、何时留、何时丢；这里只管怎么做。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { bound, clampRect, union } from "./geometry";
import type { Element, Item, MoveTo, Point, Rect, Target, TextRead } from "./os";
import { basePath, crowded, marksOf, needsCrop, overviewsFor, redraw } from "./overview";
import { amend, pad } from "./projects";
import { os, osAsync } from "./system";
import { notify } from "./ui";

export type Scene = {
  frozen: Promise<number | null>; // 冻结整屏的编号；没有屏幕录制授权或截图失败为 null
  text?: Promise<Read | undefined>; // 区域：框里的字（先原生选区，再 OCR）；元素：它上面的字
  inside?: Promise<Element[]>; // 区域：完整落在框里的元素
  done: boolean; // 已落盘或已放弃，不再处理
};

// 读到的字与它是不是截图识别出来的（识别的可能认错字，mark.md 里另写，叫 Agent 以图为准）
type Read = { text: string; ocr: boolean };
const searchable = (text: string, source: TextRead["source"]): Read | undefined =>
  text.trim() ? { text: text.trim(), ocr: source === "ocr" } : undefined;

// 选中那一刻：截下点所在的整块屏。批注 Mark 自己时留下把手与面板
export function catchScene(at: Point, includeSelf: boolean): Scene {
  const frozen = os().permissions().screen
    ? osAsync()
        .freeze(at, includeSelf ? { includeSelf: true } : undefined)
        .catch(() => null)
    : Promise.resolve(null);
  return { frozen, done: false };
}

// 区域：同时读框里的字与元素，和输入框并行，确认时一并写进这一条
export function readScene(scene: Scene, rect: Rect) {
  scene.text = osAsync()
    .readText(rect)
    .then((read) => searchable(read.text, read.source))
    .catch(() => undefined);
  scene.inside = osAsync()
    .elementsIn(rect)
    .catch(() => []);
}

// 元素：读它上面的字，供 Agent grep 定位。先用界面树里的值，没有再识别元素那一块；整扇窗口不读（太多，也说明不了是哪儿）
export function readElement(scene: Scene, e: Element, whole: boolean) {
  const value = (e.value ?? "").trim();
  if (value) scene.text = Promise.resolve({ text: value.slice(0, SEARCHABLE), ocr: false });
  else if (!whole)
    scene.text = osAsync()
      .readText(e.frame)
      .then((read) => searchable(read.text.slice(0, SEARCHABLE), read.source))
      .catch(() => undefined);
}

// 放弃：释放冻结的整屏。已落盘或已放弃的不再处理
export function dropScene(scene: Scene | undefined) {
  if (!scene || scene.done) return;
  scene.done = true;
  void scene.frozen.then((id) => {
    if (id !== null) os().dropFrozen(id);
  });
}

const POINT_SHOT = { w: 400, h: 300 }; // 点的局部图范围
const SEARCHABLE = 300; // 元素上的字至多记这么多：够 grep，又不把整屏的字倒进来
// 两张图各切哪里：局部 = 范围本身（点取它周围 400×300）；全貌 = 目标窗口（范围出了窗口就连同范围），没有窗口为整块屏
export function shotRects(d: { kind: string; rect: Rect; target: Target }) {
  const display = d.target.display.frame;
  const crop =
    d.kind === "point"
      ? clampRect({ x: d.rect.x - POINT_SHOT.w / 2, y: d.rect.y - POINT_SHOT.h / 2, ...POINT_SHOT }, display)
      : d.rect;
  const win = d.target.window?.frame;
  const r = d.rect;
  const context = win
    ? union({ x: Math.min(win.x, r.x), y: Math.min(win.y, r.y) }, { x: Math.max(win.x + win.w, r.x + r.w), y: Math.max(win.y + win.h, r.y + r.h) })
    : display;
  return { crop, context };
}

// 确认后写图，补写字与元素。截图失败只提示，位置与说明照样留着。
// 同一扇窗口同一画面的几条共用一张概览：系统层拿这次的画面和这扇窗口已有的底图比，对上就沿用，对不上（换了页面）另起一张；
// 范围小才写细节图；框和那张概览上的框嵌套重叠得厉害，才另写这条自己的全貌图。写完重画这张概览
export async function keepScene(
  scene: Scene,
  path: string,
  n: number,
  d: { kind: string; rect: Rect; target: Target; point?: Point; targets?: Target[]; moveTo?: MoveTo },
) {
  if (scene.done) return;
  scene.done = true;
  const id = await scene.frozen;
  const names = { context: `shots/${pad(n)}-context.png`, crop: `shots/${pad(n)}-crop.png` };
  let shots: string[] = [];
  let on: { k: number; area: Rect } | undefined;
  if (id !== null) {
    try {
      // 挪动的一条连同松手处一起切：细节图里看得到从哪到哪
      const reach = d.moveTo ? bound([d.rect, { ...d.moveTo.to, w: 1, h: 1 }])! : d.rect;
      const { crop, context } = shotRects({ ...d, rect: reach });
      const items = os().items(path);
      const { area: covered, same, next } = overviewsFor(items, d.target, context);
      const area = d.kind === "element" ? undefined : d.rect;
      const marks = marksOf({ n, kind: d.kind as Item["kind"], area, point: d.point, target: d.target, targets: d.targets, moveTo: d.moveTo });
      const boxesOn = (k: number) =>
        items
          .filter((i) => i.n !== n && i.overview?.k === k)
          .flatMap(marksOf)
          .filter((o) => !o.point)
          .map((o) => o.rect);
      const spec = {
        crop,
        context: covered,
        marks,
        cropDest: needsCrop(reach, d.target.window?.frame) && !d.point ? `${path}/${names.crop}` : undefined,
        contextDest: `${path}/${names.context}`,
        baseDest: basePath(path, next),
        bases: same.map((k) => ({ path: basePath(path, k), crowded: crowded(reach, boxesOn(k)) })),
      };
      const kept = await osAsync().keepFrozen(id, spec);
      const k = kept.base !== undefined ? same[kept.base] : kept.scene === "new" ? next : undefined;
      on = k === undefined ? undefined : { k, area: covered };
      shots = kept.shots.map((s) => (s.path === spec.contextDest ? names.context : names.crop));
    } catch (e) {
      on = undefined;
      notify("已记下位置，截图失败" + (e instanceof Error && e.message ? " · " + e.message : ""));
    }
  }
  // 图先写进这一条：识字与读元素慢或卡住，也不耽误图
  if (on || shots.length)
    amend(path, n, (item) => ({ ...item, ...(on ? { overview: on } : {}), shots: [...shots, ...item.shots.filter((s) => !shots.includes(s))] }));
  if (on) await redraw(path, on.k);
  const [text, inside] = await Promise.all([scene.text, scene.inside]);
  if (!text && !inside?.length) return;
  amend(path, n, (item) => ({
    ...item,
    ...(text && !item.text ? { text: text.text, ...(text.ocr ? { ocr: true } : {}) } : {}),
    ...(inside?.length ? { inside } : {}),
  }));
}
