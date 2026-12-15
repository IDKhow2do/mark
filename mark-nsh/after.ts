/**
 * [INPUT]: 依赖 system 的 os（项目与条目）/ osAsync（reshoot），overview 的 marksOf，geometry 的 bound，
 *           projects 的 amend 与 pad，ui 的提示与打开面板。
 * [OUTPUT]: 提供 beforeOf（一条的改前图与它覆盖的范围）、reshootProject（给一个组的每条拍改后图）、
 *           projectOfLink（认 mark://reshoot?project=<路径>；拼在 prompt 的 reshootLink）、openLink（系统交来的链接：认得就拍）、
 *           reshootAndShow（拍完提示一句并打开这个组的面板，面板上的按钮也走它）。
 * [POS]: 改完之后的对照。Agent 改完打开 mark://reshoot 链接（或用户在面板上点「拍改后图」），Mark 按应用包名与窗口标题
 *        找回每条标注时的那扇窗口，单独截下与改前图同一块，写成 shots/NNN-after.png 记进这条，面板里改前改后并排。
 *        找不回窗口的那条写明原因，其余照拍。链接谁都能造：只认根目录下已有的组，不认任意路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { bound } from "./geometry";
import type { After, Item, Rect } from "./os";
import { marksOf } from "./overview";
import { amend, pad } from "./projects";
import { os, osAsync } from "./system";
import { notify, openLibrary } from "./ui";

// 改前图：有细节图用细节图（范围即这条框的那一块，连同挪动的松手处），否则用这条自己的全貌图，再否则用概览图（整扇窗口）。
// 粘贴的图、只记了字的条目没有改前图
export function beforeOf(item: Item): { shot: string; area: Rect } | null {
  const crop = item.shots.find((s) => s.endsWith("-crop.png"));
  if (crop) {
    const marks = marksOf(item);
    const reach = bound([...marks.map((m) => m.rect), ...marks.flatMap((m) => (m.to ? [{ ...m.to, w: 1, h: 1 }] : []))]);
    if (reach) return { shot: crop, area: reach };
  }
  if (!item.overview) return null;
  const context = item.shots.find((s) => s.endsWith("-context.png"));
  return { shot: context ?? `shots/overview-${item.overview.k}.png`, area: item.overview.area };
}

const reason = (e: unknown) => (e instanceof Error && e.message ? e.message : "截图失败");

// 一条：找回窗口、切出改前那一块。没有改前图为 null（不拍）
async function shootOne(path: string, item: Item): Promise<After | null> {
  const before = beforeOf(item);
  if (!before) return null;
  const at = new Date().toISOString();
  const app = item.target?.app;
  const win = item.target?.window;
  if (!app?.bundle || !win?.title) return { before: before.shot, missing: "标注时没记下应用或窗口标题，找不回那扇窗口", at };
  const dest = `shots/${pad(item.n)}-after.png`;
  try {
    const shot = await osAsync().reshoot({ bundle: app.bundle, title: win.title, was: win.frame, area: before.area, before: `${path}/${before.shot}`, dest: `${path}/${dest}` });
    if (shot) return { shot: dest, before: before.shot, at };
    return { before: before.shot, missing: `没找到窗口「${win.title}」（${app.name}）：关了、最小化了或标题变了`, at };
  } catch (e) {
    return { before: before.shot, missing: reason(e), at };
  }
}

// 给一个组的每条拍改后图（一条一条来，同一扇窗口截几次也只是几次单窗截图），记进各条。返回拍到几条、没拍成几条
export async function reshootProject(path: string): Promise<{ shot: number; missing: number }> {
  let shot = 0,
    missing = 0;
  for (const item of os().items(path)) {
    const after = await shootOne(path, item);
    if (!after) continue;
    amend(path, item.n, (latest) => ({ ...latest, after }));
    if (after.shot) shot++;
    else missing++;
  }
  return { shot, missing };
}

// ---- 链接：mark://reshoot?project=<组的路径>（拼链接在 prompt.ts 的 reshootLink，提示词里要用） ----
// 认链接：只认 mark://reshoot，且 project 必须是根目录下已有的一个组（链接谁都能造，不拿它当任意路径用）
export function projectOfLink(url: string): string | null {
  let link: URL;
  try {
    link = new URL(url);
  } catch {
    return null;
  }
  if (link.protocol !== "mark:" || link.hostname !== "reshoot") return null;
  const path = link.searchParams.get("project");
  if (!path) return null;
  return os()
    .projects()
    .some((p) => p.path === path)
    ? path
    : null;
}

// 系统交来的链接：认得就拍，拍完打开这个组的面板，改前改后并排；认不得只提示一句
export async function openLink(url: string) {
  const path = projectOfLink(url);
  if (!path) {
    notify("认不得这个链接：只认 mark://reshoot?project=<已有的组>");
    return;
  }
  await reshootAndShow(path);
}

export async function reshootAndShow(path: string) {
  notify("正在拍改后图…");
  const { shot, missing } = await reshootProject(path);
  notify(shot + missing ? `改后图：拍了 ${shot} 条` + (missing ? `，${missing} 条没拍成` : "") : "这个组没有能对照的截图");
  openLibrary(path);
}
