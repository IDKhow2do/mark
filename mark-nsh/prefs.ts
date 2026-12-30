/**
 * [INPUT]: 依赖 NSH 的 signal、Storage、keymap（快捷键的写法与显示）、platform，nsh/desktop 的 Application（开机启动）、GlobalShortcut、Window，
 *           os.ts 的 TalkKey 类型，ui 的固定快捷键 UNDO / PREFS。
 * [OUTPUT]: 提供 Prefs / DEFAULTS / prefs（设置：快捷键 keys、按住说话的键、听写语言、更新渠道 Channel）、loadPrefs / savePrefs，
 *           快捷键：GlobalKey / SnipKey / ShortcutName / Keys / KeyGroup、SHORTCUTS（十六项的分组与名字）、DEFAULT_KEYS、GLOBAL_KEYS / SNIP_KEYS、labelOf、isGlobal、
 *           keyOf / keyLabel（现在的键与写给人看的键名，未设置为空串）、clearKey（清除）、resetKey（恢复默认，被占时写原因），
 *           settings / openSettings / closeSettings（设置窗口开关），recording / recordInto / takeStroke / cancelRecording / recordError（录快捷键），
 *           strokeOf（按键事件 → 快捷键写法）、canonical（比较用的规范写法）、conflictOf（分范围：全局的要带修饰键、不撞别的全局键、截图里的工具键、Mark 自己的键与系统常用键；
 *           截图里的可单按，不撞别的工具键、截图里固定的键与全局键；冲突时给一句话），
 *           talkLabel / TALK_WHY（按住说话的键名与为什么只有 ⌃ 与 fn）、langsOf（听写语言按偏好排）、armShortcut（按设置注册一个全局快捷键，改了即换，未设置不注册）与 taken（被占用时的一句话）、
 *           loginItem / useLoginItem（开机启动的读写，预览换成替身）。
 * [POS]: 设置的状态与规则，不画界面（Settings.tsx 画）。持久化在 Storage "mark.settings"（快捷键在 keys 里，v 标记设置版本；旧版最外层的 start / shot 照读）；根目录不在这里（root.ts 写进系统层的设置）。
 *        全局快捷键八个：开始标注、文字标注、截图、截图并钉住、钉住剪贴板里的图、交出去（默认 ⌥⌘C / Windows Ctrl+Alt+C）、新建组、打开项目面板（其余三个默认不设）；截图里的工具键七个（默认首字母）。
 *        录快捷键时 Mark 的应用内快捷键都让给录制（Mark.tsx 的 appKey 先问 recording），系统级的快捷键暂时注销，录完再按新的注册。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { keymap, platform, signal, Storage, type KeyEvent } from "nsh";
import { Application, GlobalShortcut, Window } from "nsh/desktop";
import type { TalkKey } from "./os";
import { PREFS, UNDO } from "./ui";

export type Lang = "zh-CN" | "en-US";
export type Channel = "stable" | "nightly"; // 更新渠道：正式版（v* 发布）、每夜版（main 上每次推送）
// ============================================================================
//  快捷键：两种范围。全局的在任何应用里都能按（系统级注册）；截图里的只在截图时按（应用内，可以不带修饰键）。
//  录制、冲突、清除与恢复默认都按名字走；空串为「未设置」
// ============================================================================
export type GlobalKey = "start" | "textMark" | "shot" | "shotPin" | "pinClip" | "handOff" | "newGroup" | "library";
export type SnipKey = "shape" | "arrow" | "pen" | "text" | "number" | "mosaic" | "eraser" | "snipMark";
export type ShortcutName = GlobalKey | SnipKey;
export type Keys = Record<ShortcutName, string>;
export type KeyGroup = "mark" | "shot" | "project" | "snip";
// 设置里的排法：分组与名字。截图里的七个与工具条同序
export const SHORTCUTS: { name: ShortcutName; label: string; group: KeyGroup }[] = [
  { name: "start", label: "开始标注", group: "mark" },
  { name: "textMark", label: "文字标注", group: "mark" },
  { name: "shot", label: "截图", group: "shot" },
  { name: "shotPin", label: "截图并钉住", group: "shot" },
  { name: "pinClip", label: "钉住剪贴板里的图", group: "shot" },
  { name: "handOff", label: "交出去", group: "project" },
  { name: "newGroup", label: "新建组", group: "project" },
  { name: "library", label: "打开项目面板", group: "project" },
  { name: "shape", label: "形状", group: "snip" },
  { name: "arrow", label: "箭头", group: "snip" },
  { name: "pen", label: "画笔", group: "snip" },
  { name: "text", label: "文字", group: "snip" },
  { name: "number", label: "编号", group: "snip" },
  { name: "mosaic", label: "打码", group: "snip" },
  { name: "eraser", label: "橡皮擦", group: "snip" },
  { name: "snipMark", label: "批注这张图", group: "snip" },
];
const LABELS = Object.fromEntries(SHORTCUTS.map((k) => [k.name, k.label])) as Record<ShortcutName, string>;
export const labelOf = (name: ShortcutName) => LABELS[name];
export const isGlobal = (name: ShortcutName) => SHORTCUTS.find((k) => k.name === name)!.group !== "snip";
export const GLOBAL_KEYS = SHORTCUTS.filter((k) => k.group !== "snip").map((k) => k.name as GlobalKey);
export const SNIP_KEYS = SHORTCUTS.filter((k) => k.group === "snip").map((k) => k.name as SnipKey);

export type Prefs = { keys: Keys; talk: TalkKey; lang: Lang; channel: Channel };
// 默认：开始标注 ⌥⌘M，交出去 ⌥⌘C（Windows 为 Ctrl+Alt+M / Ctrl+Alt+C）；截图在 macOS 上是 ⌥W（用户定的，一只手按得到），Windows 仍是 Ctrl+Alt+A（Alt+W 是许多应用「窗口」菜单的键，国内截图工具的老习惯也是它）。
// 都不碰系统截屏的 ⇧⌘3/4/5，也不撞微信在 Mac 上的 ⌃⌘A。文字标注、截图并钉住是它俩再加 ⇧。
// 钉住剪贴板、新建组、打开项目面板先不设：顺手的 ⌥⌘V / ⌥⌘P / ⌥⌘L 都是访达或常用应用自己的键，全局一占就把它们挡了。
// 截图里的工具按首字母：R 矩形（形状）、A 箭头、P 画笔、T 文字、N 编号、M 打码、E 橡皮擦；批注这张图是 ⌘↩（回车是复制，加 ⌘ 是「记成一条」）
const mac = platform.os === "macos";
export const DEFAULT_KEYS: Keys = {
  start: "mod+alt+m",
  textMark: "alt+shift+mod+m",
  shot: mac ? "alt+w" : "mod+alt+a",
  shotPin: mac ? "alt+shift+w" : "alt+shift+mod+a",
  pinClip: "",
  handOff: "mod+alt+c",
  newGroup: "",
  library: "",
  shape: "r",
  arrow: "a",
  pen: "p",
  text: "t",
  number: "n",
  mosaic: "m",
  eraser: "e",
  snipMark: "mod+enter",
};
export const DEFAULTS: Prefs = { keys: DEFAULT_KEYS, talk: "control", lang: "zh-CN", channel: "stable" };
const KEY = "mark.settings";
const SETTINGS_VERSION = 2;
// 旧版 macOS 的截图默认键：存下的还是它，当作没改过，换成新的默认
const OLD_MAC_DEFAULTS: Partial<Keys> = { shot: "mod+alt+a", shotPin: "alt+shift+mod+a" };

export const prefs = signal<Prefs>(DEFAULTS);

// 读快捷键：从默认出发逐个换上存下的；空串（未设置）照收，与已排好的冲突就留默认。旧版把开始标注与截图存在最外层
function validKeys(p: Record<string, unknown>): Keys {
  const saved = (p.keys && typeof p.keys === "object" ? p.keys : {}) as Record<string, unknown>;
  const version = typeof p.v === "number" ? p.v : 1;
  const keys = { ...DEFAULT_KEYS };
  for (const { name } of SHORTCUTS) {
    const want = saved[name] ?? (name === "start" || name === "shot" ? p[name] : undefined);
    if (typeof want !== "string" || canonical(want) === canonical(keys[name] || "+")) continue;
    if (mac && OLD_MAC_DEFAULTS[name] && canonical(want) === canonical(OLD_MAC_DEFAULTS[name]!)) continue;
    // 旧版（v < 2）的「交出去」默认未设置，存下的空串当作没改过，升级到默认的 ⌥⌘C（Windows Ctrl+Alt+C）
    if (version < 2 && name === "handOff" && want === "") continue;
    if (want === "") keys[name] = "";
    else if (!conflictIn(keys, want, name)) keys[name] = canonical(want);
  }
  return keys;
}
function valid(raw: unknown): Partial<Prefs> {
  const p = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Partial<Prefs> = { keys: validKeys(p) };
  if (p.talk === "control" || (p.talk === "fn" && mac)) out.talk = p.talk;
  if (p.lang === "zh-CN" || p.lang === "en-US") out.lang = p.lang;
  if (p.channel === "stable" || p.channel === "nightly") out.channel = p.channel;
  return out;
}

// 读设置：坏了或认不得的项用默认值，其余照旧
export async function loadPrefs() {
  const raw = await Storage.getItem(KEY).catch(() => null);
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {}
  prefs.set({ ...DEFAULTS, ...valid(parsed) });
}
export function savePrefs(patch: Partial<Prefs>) {
  const next = { ...prefs(), ...patch };
  prefs.set(next);
  void Storage.setItem(KEY, JSON.stringify({ ...next, v: SETTINGS_VERSION }));
}
export const keyOf = (name: ShortcutName) => prefs().keys[name];
// 写给人看的键名；未设置为空串
export const keyLabel = (name: ShortcutName) => (keyOf(name) ? keymap.label(keyOf(name)) : "");
const saveKey = (name: ShortcutName, stroke: string) => savePrefs({ keys: { ...prefs().keys, [name]: stroke } });
// 清除：这一项变成未设置
export function clearKey(name: ShortcutName) {
  if (recording() === name) cancelRecording();
  recordError.set(null);
  saveKey(name, "");
}
// 恢复默认：默认的键已被别的项占了就不换，写一句为什么
export function resetKey(name: ShortcutName) {
  const want = DEFAULT_KEYS[name];
  const why = want ? conflictOf(want, name) : null;
  if (why) return void recordError.set({ name, text: `默认的 ${keymap.label(want)} ${why}` });
  recordError.set(null);
  saveKey(name, want);
}

// ---- 设置窗口开关 ----
export const settings = signal(false);
// 已经开着就提到最前
export function openSettings() {
  if (settings()) Window.get("settings")?.focus();
  else settings.set(true);
}
export function closeSettings() {
  cancelRecording();
  settings.set(false);
}

// ============================================================================
//  快捷键的写法：与 keymap 相同（"mod+alt+m"）。比较前先规范：
//  macOS 上 mod 即 ⌘（cmd），Windows 上 mod 即 Ctrl；修饰键按固定次序排
// ============================================================================

const ORDER = ["ctrl", "alt", "shift", "mod", "cmd"];
const ALIAS: Record<string, string> = { control: "ctrl", option: "alt", opt: "alt", command: "cmd", meta: "cmd", super: "cmd", win: "cmd", cmdorctrl: "mod", "=": "plus", "-": "minus", esc: "escape", return: "enter" };
export function canonical(stroke: string) {
  const parts = stroke.toLowerCase().split("+");
  // 「mod+plus」里的 + 写成了 plus；末尾空串是「mod++」这种写法
  const key = parts.pop() || "plus";
  const mods = new Set(
    parts.map((m) => {
      const a = ALIAS[m] ?? m;
      if (mac && a === "cmd") return "mod";
      if (!mac && a === "ctrl") return "mod";
      return a;
    }),
  );
  return [...ORDER.filter((m) => mods.has(m)), ALIAS[key] ?? key].join("+");
}

// 按键事件 → 快捷键写法；只按着修饰键时为 null（还在等主键）。按物理键位认，换了键盘布局也一样
const NAMED: Record<string, string> = {
  Space: "space", Enter: "enter", NumpadEnter: "enter", Tab: "tab", Backspace: "backspace", Delete: "delete", Escape: "escape",
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown",
  Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Backquote: "`",
  Minus: "minus", Equal: "plus", Insert: "insert",
};
const MODIFIER_KEYS = /^(Shift|Control|Alt|Meta|OS|Fn|CapsLock)/;
export function strokeOf(e: Pick<KeyEvent, "key" | "code" | "modifiers">): string | null {
  const code = e.code || "";
  if (MODIFIER_KEYS.test(code) || MODIFIER_KEYS.test(e.key)) return null;
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3).toLowerCase();
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^F\d{1,2}$/.test(code)) key = code.toLowerCase();
  else if (NAMED[code]) key = NAMED[code];
  else if (NAMED[e.key]) key = NAMED[e.key];
  else if (e.key.length === 1) key = ALIAS[e.key.toLowerCase()] ?? e.key.toLowerCase();
  if (!key) return null;
  const m = e.modifiers;
  const mods = mac
    ? [m.control && "ctrl", m.alt && "alt", m.shift && "shift", m.platform && "mod"]
    : [m.alt && "alt", m.shift && "shift", m.control && "mod", m.platform && "cmd"];
  return canonical([...mods.filter(Boolean), key].join("+"));
}

// ---- 冲突：Mark 自己的键、系统常用键 ----
// Mark 在应用内占用的键（撤销、粘贴、设置、Esc 与粒度的 ↑↓）
const OWN: [string, string][] = [
  [UNDO, "Mark 的「撤销」"],
  ["mod+v", "Mark 的「粘贴图片」"],
  [PREFS, "Mark 的「设置」"],
];
const SYSTEM_MAC: [string, string][] = [
  ["mod+space", "聚焦搜索"], ["ctrl+space", "切换输入法"], ["ctrl+alt+space", "切换输入法"], ["ctrl+mod+space", "表情与符号"],
  ["mod+tab", "切换应用"], ["mod+`", "切换窗口"], ["mod+q", "退出应用"], ["mod+w", "关闭窗口"], ["mod+h", "隐藏应用"], ["alt+mod+h", "隐藏其他应用"],
  ["mod+m", "最小化"], ["mod+c", "拷贝"], ["mod+x", "剪切"], ["mod+a", "全选"], ["mod+s", "存储"], ["mod+f", "查找"], ["mod+n", "新建"], ["mod+o", "打开"], ["mod+p", "打印"], ["mod+t", "新标签页"],
  ["shift+mod+z", "重做"], ["shift+mod+3", "截屏"], ["shift+mod+4", "截屏"], ["shift+mod+5", "截屏与录屏"], ["ctrl+shift+mod+3", "截屏到剪贴板"], ["ctrl+shift+mod+4", "截屏到剪贴板"],
  ["alt+mod+escape", "强制退出"], ["ctrl+mod+q", "锁定屏幕"], ["alt+mod+d", "显示或隐藏程序坞"], ["ctrl+mod+f", "全屏"], ["shift+mod+/", "帮助"],
  ["ctrl+up", "调度中心"], ["ctrl+down", "应用窗口"], ["ctrl+left", "切换桌面"], ["ctrl+right", "切换桌面"],
];
const SYSTEM_WIN: [string, string][] = [
  ["alt+tab", "切换窗口"], ["alt+f4", "关闭窗口"], ["alt+space", "窗口菜单"], ["mod+escape", "开始菜单"], ["mod+shift+escape", "任务管理器"], ["mod+alt+delete", "安全选项"],
  ["mod+c", "复制"], ["mod+x", "剪切"], ["mod+a", "全选"], ["mod+s", "保存"], ["mod+f", "查找"], ["mod+n", "新建"], ["mod+o", "打开"], ["mod+p", "打印"], ["mod+w", "关闭"], ["mod+y", "重做"],
  ["mod+tab", "切换标签页"], ["mod+space", "切换输入法"], ["shift+mod", "切换输入法"], ["alt+shift", "切换输入法"],
];
// 截图里固定的键：收尾、撤销重做、挪选区、Esc
const SNIP_FIXED: [string, string][] = [
  ["escape", "放弃"], ["enter", "复制"], ["mod+c", "复制"], ["mod+s", "存进当前组"], ["shift+mod+s", "另存为"], [UNDO, "撤销"], ["shift+mod+z", "重做"],
  ["left", "挪选区"], ["right", "挪选区"], ["up", "挪选区"], ["down", "挪选区"],
  ["shift+left", "挪选区"], ["shift+right", "挪选区"], ["shift+up", "挪选区"], ["shift+down", "挪选区"],
];

/** stroke 不能用时给一句为什么；能用为 null。name 为正在录的那一个（它现在的写法不算冲突）。 */
export const conflictOf = (stroke: string, name: ShortcutName) => conflictIn(prefs().keys, stroke, name);
function conflictIn(keys: Keys, stroke: string, name: ShortcutName): string | null {
  const c = canonical(stroke);
  const parts = c.split("+");
  const key = parts.pop()!;
  if (!key || ORDER.includes(key)) return "还差一个主键";
  if (!mac && parts.includes("cmd")) return "Win 键的组合归系统";
  const global = isGlobal(name);
  if (global && !parts.some((m) => m === "mod" || m === "ctrl" || m === "alt"))
    return mac ? "要带 ⌘、⌥ 或 ⌃：单按一个键会挡住打字" : "要带 Ctrl 或 Alt：单按一个键会挡住打字";
  // 同一范围里不能重；全局的在截图时也有效，所以截图里的也不能与全局的重
  for (const { name: other, label } of SHORTCUTS)
    if (other !== name && keys[other] && canonical(keys[other]) === c && (isGlobal(other) || !global))
      return isGlobal(other) === global ? `已是 Mark 的「${label}」` : `已是 Mark 全局的「${label}」`;
  if (!global) {
    for (const [s, label] of SNIP_FIXED) if (canonical(s) === c) return `截图里已是「${label}」`;
    return null;
  }
  // 全局的也不能挡住截图里的工具键（截图时按了会变成全局动作）
  for (const other of SNIP_KEYS) if (keys[other] && canonical(keys[other]) === c) return `截图里已是「${LABELS[other]}」`;
  for (const [s, label] of OWN) if (canonical(s) === c) return `已是${label}`;
  for (const [s, label] of mac ? SYSTEM_MAC : SYSTEM_WIN) if (canonical(s) === c) return `与系统的「${label}」冲突`;
  return null;
}

// ============================================================================
//  录快捷键：点一下开始录，按下新的组合键即存；Esc 作废
// ============================================================================

export const recording = signal<ShortcutName | null>(null);
export const recordError = signal<{ name: ShortcutName; text: string } | null>(null);
export function recordInto(name: ShortcutName) {
  recordError.set(null);
  recording.set(name);
}
export function cancelRecording() {
  recording.set(null);
}

/** 录制中收到一个快捷键（录制框的按键，或被 Mark 的应用内快捷键截下的那一个）。返回是否收下。 */
export function takeStroke(stroke: string): boolean {
  const name = recording();
  if (!name) return false;
  if (canonical(stroke) === "escape") {
    cancelRecording();
    return true;
  }
  const why = conflictOf(stroke, name);
  if (why) {
    recordError.set({ name, text: `${keymap.label(stroke)} ${why}` });
    return true;
  }
  recordError.set(null);
  recording.set(null);
  saveKey(name, canonical(stroke));
  return true;
}

// ---- 按住说话的键：只能是 ⌃ 或 fn，设置里是二选一，不录 ----
// ⌥ 是记位置、⇧ 是多选、⌘ 是拖动挪到：都是拾取手势，按住说话只剩 ⌃ 与 fn（Windows 读不到 fn，只有 Ctrl）
export const TALK_WHY = mac ? "⌥ ⇧ ⌘ 已是拾取手势" : "Windows 上用 Ctrl";
export const talkLabel = (k: TalkKey) => (k === "fn" ? "fn" : mac ? "⌃" : "Ctrl");

// ---- 听写语言：选中的在前，本机识别不了再试另一个 ----
export const LANG_LABEL: Record<Lang, string> = { "zh-CN": "中文", "en-US": "English" };
export const langsOf = (lang: Lang): string[] => [lang, ...(["zh-CN", "en-US"] as Lang[]).filter((l) => l !== lang)];

// ============================================================================
//  全局快捷键：按设置注册；改了就换；未设置就不注册；录制中先让出来
// ============================================================================

// 注册失败时的一句话（按名字），设置里与提示条都用
export const taken = signal<Partial<Record<ShortcutName, string>>>({});
const FALLBACK: Partial<Record<GlobalKey, string>> = {
  start: "点把手开始",
  textMark: "点把手上的文字",
  shot: "点把手上的截图",
  handOff: "点把手上的交出去",
  newGroup: "点把手上的新建组",
  library: "点把手上的历史",
};
/** 注册 prefs().keys[name]。返回 sync（按设置重新注册）与 stop。只在正式运行（global）时调用。 */
export function armShortcut(name: GlobalKey, run: () => void, report: (text: string) => void) {
  let alive = true;
  let held: string | null = null;
  let busy = Promise.resolve();
  const sync = () => {
    const want = recording() ? null : prefs().keys[name] || null;
    busy = busy.then(async () => {
      if (!alive || want === held) return;
      if (held) GlobalShortcut.unregister(held);
      held = null;
      if (!want) return;
      const ok = await GlobalShortcut.register(want, run).catch(() => false);
      if (ok) {
        held = want;
        taken.set({ ...taken(), [name]: "" });
      } else {
        taken.set({ ...taken(), [name]: `${keymap.label(want)} 被别的应用占用了` });
        report(`${keymap.label(want)} 被占用，${FALLBACK[name] ?? "在设置里换一个"}`);
      }
    });
  };
  return {
    sync,
    stop() {
      alive = false;
      if (held) GlobalShortcut.unregister(held);
      held = null;
    },
  };
}

// ---- 开机启动：系统说了算（用户可能在系统设置里改过），每次打开设置时现问 ----
export type LoginItem = { get(): Promise<boolean>; set(on: boolean): Promise<void> };
export let loginItem: LoginItem = { get: () => Application.launchAtLogin(), set: (on) => Application.setLaunchAtLogin(on) };
export const useLoginItem = (item: LoginItem) => (loginItem = item);
