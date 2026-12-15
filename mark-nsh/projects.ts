/**
 * [INPUT]: 依赖 system 的 os()（项目文件夹读写、在访达中打开、源码目录）与 osAsync()（剪贴板图片）、
 *           prompt 的 folderPrompt、ui 的 notify，
 *           NSH 的 Clipboard、Storage、signal、computed。
 * [OUTPUT]: 提供 projects / currentProject / itemsOf（随 version 刷新）、current、loadCurrent、ensureCurrent、
 *           createProject、renameProject、choose、reveal、revealItem（在访达里选中这一条的文件）、copyPrompt、copySay（复制一条的原话）、editSay、removeItem、record、amend（后台补写一条）、addShots、
 *           findProject、refresh、attempt、pad、attachPaste（粘贴图片进 shots/，后台读剪贴板）、
 *           pasteImageItem（一张图自成一条）、removeShot，以及 savedTick（每记下一条加一）、lastMade（这次运行里最后记下、
 *           还在的那一条）与 undoLast（删掉它）。
 * [POS]: 项目即文件夹的界面侧状态。当前项目只是一条偏好（存 NSH Storage）；批注本身都在文件夹里。
 *        复制当前组的提示词即合上它（交出去了）：之后没有当前组，下一条记下时才建新组。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { Clipboard, computed, signal, Storage } from "nsh";
import type { Item, Project } from "./os";
import { redraw } from "./overview";
import { folderPrompt } from "./prompt";
import { os, osAsync } from "./system";
import { notify } from "./ui";

const CURRENT_KEY = "mark.current";
// 系统层是同步的普通函数，不会通知界面；每次改动后加一，读的地方随之重算。
// 0 表示还没启动：入口装上系统层之前不读盘（computed 在模块加载时就会求值）
const version = signal(0);
const bump = () => version.set(version() + 1);
export const refresh = bump; // 启动完成，或系统层在界面之外被改过（导入旧数据）后调用
export const current = signal<string | null>(null);
// 这次运行里记下的批注，按先后。撤销只删这里面最后一条，不碰以前的
const made = signal<{ path: string; n: number }[]>([]);
export const savedTick = signal(0); // 每记下一条加一：把手的件数角标据此胀一下
function remember(path: string, n: number) {
  made.set([...made(), { path, n }]);
  savedTick.set(savedTick() + 1);
}
export const lastMade = () => made()[made().length - 1] ?? null;

// 系统层出错（磁盘、权限）时给一句提示，界面不崩
export function attempt<T>(action: () => T, failure: string): T | undefined {
  try {
    return action();
  } catch (e) {
    notify(failure + (e instanceof Error && e.message ? " · " + e.message : ""));
    return undefined;
  }
}

export const projects = computed(() => {
  if (!version()) return [];
  return attempt(() => os().projects(), "读不到项目文件夹") ?? [];
});
export const currentProject = computed(() => projects().find((p) => p.path === current()) ?? null);
export function itemsOf(path: string): Item[] {
  if (!version()) return [];
  return attempt(() => os().items(path), "读不到这个项目") ?? [];
}
export const findProject = (path: string) => projects().find((p) => p.path === path) ?? null;

// 根目录搬了家（~/Documents/Mark → ~/Mark）：记着的当前组路径跟着换
export async function rootMoved(from: string, to: string) {
  const saved = await Storage.getItem(CURRENT_KEY);
  if (saved && (saved === from || saved.startsWith(from + "/"))) await Storage.setItem(CURRENT_KEY, to + saved.slice(from.length));
}
// 存的是空串：上一组已交出去、合上了，下一条进新组（重启后也一样，不回到刚交出去的那组）
export async function loadCurrent() {
  const saved = await Storage.getItem(CURRENT_KEY);
  if (saved === CLOSED) current.set(null);
  else if (saved && findProject(saved)) current.set(saved);
  else current.set(projects()[0]?.path ?? null);
}
export function choose(path: string) {
  current.set(path);
  void Storage.setItem(CURRENT_KEY, path);
}
// 合上当前组：之后没有当前组，下一条记下时才建新组（不留空组）。把手的件数随之归零
const CLOSED = "";
function closeCurrent() {
  current.set(null);
  void Storage.setItem(CURRENT_KEY, CLOSED);
}

// 名字只用日期，避开 Windows 不许的字符；重名时补序号
function freshName() {
  const d = new Date();
  const base = `批注 ${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const taken = new Set(projects().map((p) => p.name));
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base} ${i}`;
  return name;
}
export function createProject(name = freshName()): Project | undefined {
  const made = attempt(() => os().createProject(name), "没能新建项目");
  if (!made) return undefined;
  choose(made.path);
  bump();
  return made;
}
export function ensureCurrent(): Project | undefined {
  return currentProject() ?? createProject();
}
export function renameProject(path: string, name: string): Project | undefined {
  if (!name.trim()) return findProject(path) ?? undefined;
  const renamed = attempt(() => os().renameProject(path, name.trim()), "没能改名");
  if (!renamed) return undefined;
  if (current() === path) choose(renamed.path);
  made.set(made().map((m) => (m.path === path ? { ...m, path: renamed.path } : m)));
  bump();
  return renamed;
}
export const reveal = (path: string) => attempt(() => os().reveal(path), "没能打开文件夹");
// 一条批注的文件 items/NNN.json：在访达里打开它所在的文件夹并选中它
export const revealItem = (path: string, n: number) => attempt(() => os().reveal(`${path}/items/${pad(n)}.json`), "没能打开文件夹");

// 复制一条的原话；没写话的（只框了一块）复制识别出的字
export async function copySay(item: Item): Promise<boolean> {
  const words = item.say || item.text || "";
  if (!words) {
    notify("这条没有文字可复制");
    return false;
  }
  const result = await Clipboard.writeText(words);
  notify(result === "failed" ? "没有复制成功" : `已复制第 ${item.n} 条`);
  return result !== "failed";
}

// 复制成功返回 true：把手据此在「交出去」上亮一下对勾。
// 复制 = 这一组交出去了：复制的是当前组就合上它，下一条进新组；复制以前的组不动当前组
export async function copyPrompt(path: string): Promise<boolean> {
  const p = findProject(path);
  if (!p) return false;
  const items = attempt(() => os().items(path), "读不到批注") ?? [];
  const result = await Clipboard.writeText(folderPrompt(p, items, os().sourceDir() ?? undefined));
  if (result === "failed") {
    notify("没有复制成功");
    return false;
  }
  const done = path === current();
  if (done) closeCurrent();
  notify(done ? "已复制，下一条进新组" : `已复制「${p.name}」的提示词`);
  return true;
}

export function editSay(path: string, n: number, say: string) {
  // 以文件夹里的最新一份为准：编辑期间可能刚粘贴过图片、补过截图
  attempt(() => {
    const latest = os().items(path).find((i) => i.n === n);
    if (latest && latest.say !== say.trim()) os().saveItem(path, { ...latest, say: say.trim() });
  }, "没能保存");
  bump();
}
export function removeItem(path: string, n: number) {
  const k = attempt(() => os().items(path).find((i) => i.n === n)?.overview?.k, "没能删除");
  attempt(() => os().deleteItem(path, n), "没能删除");
  // 这扇窗口还有别的批注：重画概览，去掉这一条的框（没有了的话系统层已删掉图）
  if (k) void redraw(path, k);
  made.set(made().filter((m) => !(m.path === path && m.n === n)));
  bump();
}
// 撤销：删掉这次运行里最后记下的一条（项目改名后按新路径找）。返回删掉的那条，没有可撤销的返回 null
export function undoLast(): { path: string; n: number } | null {
  const last = lastMade();
  if (!last) return null;
  removeItem(last.path, last.n);
  return last;
}
// 新批注写进当前项目；没有当前项目时先建一个
export function record(item: Omit<Item, "n">): { project: Project; item: Item } | undefined {
  const project = ensureCurrent();
  if (!project) return undefined;
  const saved = attempt(() => os().saveItem(project.path, item), "没能记下这条批注");
  bump();
  if (saved) remember(project.path, saved.n);
  return saved ? { project, item: saved } : undefined;
}
// 补写一条：截图、框里的字与元素、粘贴的图都在后台，可能同时回来，每次以文件夹里的最新一份为准再改。这条已删就不写
export function amend(path: string, n: number, change: (item: Item) => Item) {
  attempt(() => {
    const latest = os().items(path).find((i) => i.n === n);
    if (latest) os().saveItem(path, change(latest));
  }, "没能补写这条批注");
  bump();
}
const reshoot = (path: string, n: number, change: (shots: string[]) => string[]) =>
  amend(path, n, (item) => ({ ...item, shots: change(item.shots) }));
export const addShots = (path: string, n: number, names: string[]) =>
  reshoot(path, n, (shots) => [...shots, ...names.filter((s) => !shots.includes(s))]);

// 截图文件名以批注编号开头：shots/001-crop.png
export const pad = (n: number) => String(n).padStart(3, "0");
// 粘贴：把剪贴板里的图片存成 shots/NNN-paste[-k].png，记进第 n 条。剪贴板里没有图片时返回 false
export async function attachPaste(path: string, n: number): Promise<boolean> {
  const taken = new Set(itemsOf(path).find((i) => i.n === n)?.shots ?? []);
  let k = 1,
    name = `shots/${pad(n)}-paste.png`;
  while (taken.has(name)) name = `shots/${pad(n)}-paste-${++k}.png`;
  let shot;
  try {
    shot = await osAsync().clipboardImage(`${path}/${name}`);
  } catch (e) {
    notify("没能保存粘贴的图片" + (e instanceof Error && e.message ? " · " + e.message : ""));
    return false;
  }
  if (!shot) return false;
  addShots(path, n, [name]);
  return true;
}
// 文件夹页里直接粘贴：一张图自成一条批注（kind image，不指向屏幕）。剪贴板里没有图片时撤掉这条
export async function pasteImageItem(path: string): Promise<Item | undefined> {
  const item = attempt(
    () => os().saveItem(path, { kind: "image", say: "", shots: [], at: new Date().toISOString() }),
    "没能新建图片批注",
  );
  if (!item) return undefined;
  bump();
  if (await attachPaste(path, item.n)) {
    remember(path, item.n);
    return item;
  }
  removeItem(path, item.n);
  return undefined;
}
// 去掉一张图：只从批注里移除，文件留在 shots/ 里由用户自己处理
export function removeShot(path: string, item: Item, shot: string) {
  reshoot(path, item.n, (shots) => shots.filter((s) => s !== shot));
}
