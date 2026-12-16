/**
 * [INPUT]: 依赖 system 的 os()（读项目里的条目）与 osAsync()（画概览图），geometry 的 area / intersects，os.ts 的类型。
 * [OUTPUT]: 提供 windowKey（哪几条算同一扇窗口）、overviewsFor（这条可能画在哪几张概览图上、底图覆盖哪里）、marksOf（一条在概览上画什么：
 *           框、点下处的圈、合成一条的 3a / 3b…、挪动的箭头）、partLetter（a、b、c…）、
 *           needsCrop（选中的范围小才要细节图）、crowded（框和同一张概览上的框嵌套或重叠得厉害，另给这条自己的全貌图）、
 *           redraw（按项目里现有的条目重画第 k 张概览图）、imageTokens（一张图大约占 Agent 多少 token）。
 * [POS]: 交给 Agent 的图怎么省：同一扇窗口同一画面的几条画在一张 shots/overview-<k>.png 上（底图 window-<k>.png），
 *        窗口换了页面另起一张、换回来落回原来那张；细节图只给小范围，自己的全貌图只在框挤在一起时给。scene.ts 在确认时用它，projects.ts 在删除与撤销后重画。
 *        不依赖 projects，免得循环引用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { intersects } from "./geometry";
import type { Item, OverviewMark, Rect, Target } from "./os";
import { os, osAsync } from "./system";

// 小范围：不到窗口面积的 SMALL_AREA，或长边不到 SMALL_EDGE pt，才另给原分辨率的细节图
const SMALL_AREA = 0.25;
const SMALL_EDGE = 400;
// 框挤在一起：与同窗口某条的重叠占较小那个框的 CROWD 以上（含嵌套）
const CROWD = 0.6;

export const basePath = (path: string, k: number) => `${path}/shots/window-${k}.png`;
export const overviewPath = (path: string, k: number) => `${path}/shots/overview-${k}.png`;

// 同一扇窗口：同一应用、同一标题、同样的位置与大小（窗口挪过就另起一张，框才对得上底图）
export function windowKey(t: Target | undefined): string {
  const w = t?.window;
  const f = w?.frame ?? t?.display.frame;
  const app = t?.app?.bundle ?? t?.app?.name ?? "";
  return [app, w?.title ?? "", f ? [f.x, f.y, f.w, f.h].map(Math.round).join(",") : ""].join("|");
}

// 这条可能画在哪几张概览上：同一扇窗口已有的几张（换过页面就不止一张，keepFrozen 比画面挑一张），都对不上时用 next。
// 同一扇窗口的几张共用第一张的底图范围，画面才比得了
export function overviewsFor(items: Item[], target: Target, context: Rect): { area: Rect; same: number[]; next: number } {
  const key = windowKey(target);
  const same = items.filter((i) => i.overview && windowKey(i.target) === key).map((i) => i.overview!);
  const ks = [...new Set(same.map((o) => o.k))].sort((a, b) => a - b);
  const next = Math.max(0, ...items.map((i) => i.overview?.k ?? 0)) + 1;
  return { area: same.find((o) => o.k === ks[0])?.area ?? context, same: ks, next };
}

// 合成一条的第 i 个元素的字母：a、b、c…（与 mark.md 一致）
export const partLetter = (i: number): string =>
  i < 26 ? String.fromCharCode(97 + i) : partLetter(Math.floor(i / 26) - 1) + partLetter(i % 26);

// 一条在概览上画什么：元素取最深元素的框，区域与点取 area；选中整扇窗口时只画点下处；
// ⇧ 单击合成的一条每个元素一个框，编号牌 3a、3b…；⌘ 拖动的一条在元素上画框，再画箭头指到松手处
export function marksOf(i: Pick<Item, "n" | "kind" | "area" | "point" | "target" | "targets" | "moveTo">): OverviewMark[] {
  const label = String(i.n);
  if (i.point) return [{ rect: { ...i.point, w: 1, h: 1 }, label, point: true }];
  if (i.targets?.length)
    return i.targets.flatMap((t, k) => (t.chain[0] ? [{ rect: t.chain[0].frame, label: label + partLetter(k), point: false }] : []));
  if (i.moveTo) return [{ rect: i.moveTo.from, label, point: false, to: i.moveTo.to }];
  const rect = i.area ?? i.target?.chain[0]?.frame;
  if (!rect) return [];
  return [{ rect, label, point: i.kind === "point" }];
}

export function needsCrop(rect: Rect, win: Rect | undefined) {
  if (Math.max(rect.w, rect.h) < SMALL_EDGE) return true;
  return !!win && rect.w * rect.h < SMALL_AREA * win.w * win.h;
}

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
export function crowded(rect: Rect, others: Rect[]) {
  return others.some((o) => intersects(rect, o) && overlap(rect, o) >= CROWD * Math.min(rect.w * rect.h, o.w * o.h));
}

// 按项目里现有的条目重画第 k 张概览：底图上每条一个框（或点下处的圈）与编号。没有条目了就不画（系统层删条目时已删掉图）。
// 同一项目的重画排队做，后一次总看得到前一次之后的条目
const queue = new Map<string, Promise<void>>();
export function redraw(path: string, k: number): Promise<void> {
  const run = async () => {
    const items = os()
      .items(path)
      .filter((i) => i.overview?.k === k);
    if (!items.length) return;
    const marks = items.flatMap(marksOf);
    await osAsync()
      .renderOverview({ base: basePath(path, k), covered: items[0]!.overview!.area, marks, dest: overviewPath(path, k) })
      .catch(() => undefined);
  };
  const next = (queue.get(path) ?? Promise.resolve()).then(run, run);
  queue.set(path, next);
  return next;
}

// 一张 w×h 像素的图大约占多少 token（按 28 像素一格计）
export const imageTokens = (w: number, h: number) => Math.ceil(w / 28) * Math.ceil(h / 28);
