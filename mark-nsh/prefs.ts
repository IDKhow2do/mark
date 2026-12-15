/**
 * [INPUT]: 依赖 NSH 的 signal、Storage、keymap（快捷键的写法与显示）、platform，nsh/desktop 的 Application（开机启动）、GlobalShortcut、Window，
 *           os.ts 的 TalkKey 类型，ui 的固定快捷键 UNDO / PREFS。
 * [OUTPUT]: 提供 Prefs / DEFAULTS / prefs（设置：开始标注与截图的快捷键、按住说话的键、听写语言、更新渠道 Channel）、loadPrefs / savePrefs / resetPref，
 *           settings / openSettings / closeSettings（设置窗口开关），recording / recordInto / takeStroke / cancelRecording / recordError（录快捷键），
 *           strokeOf（按键事件 → 快捷键写法）、canonical（比较用的规范写法）、conflictOf（与 Mark 自己的键、系统常用键冲突时给一句话），
 *           talkLabel / TALK_WHY（按住说话的键名与为什么只有 ⌃ 与 fn）、langsOf（听写语言按偏好排）、armShortcut（按设置注册系统级的开始标注或截图，改了即换）与 taken（被占用时的一句话）、
 *           loginItem / useLoginItem（开机启动的读写，预览换成替身）。
 * [POS]: 设置的状态与规则，不画界面（Settings.tsx 画）。持久化在 Storage "mark.settings"；根目录不在这里（root.ts 写进系统层的设置）。
 *        录快捷键时 Mark 的应用内快捷键都让给录制（Mark.tsx 的 appKey 先问 recording），系统级的快捷键暂时注销，录完再按新的注册。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { keymap, platform, signal, Storage, type KeyEvent } from "nsh";
import { Application, GlobalShortcut, Window } from "nsh/desktop";
import type { TalkKey } from "./os";
import { PREFS, UNDO } from "./ui";

export type Lang = "zh-CN" | "en-US";
export type Channel = "stable" | "nightly"; // 更新渠道：正式版（v* 发布）、每夜版（main 上每次推送）
export type Prefs = { start: string; shot: string; talk: TalkKey; lang: Lang; channel: Channel };
// 系统级快捷键：开始标注与截图，录制、冲突与注册都按名字走
export type ShortcutName = "start" | "shot";
// 截图默认 ⌥⌘A（Windows Ctrl+Alt+A）：与开始标注 ⌥⌘M 同一组修饰键，好记；A 是国内截图工具的老习惯（QQ、微信在 Windows 上就是 Ctrl+Alt+A）；
// 不碰系统截屏的 ⇧⌘3/4/5，也不撞微信在 Mac 上的 ⌃⌘A
export const DEFAULTS: Prefs = { start: "mod+alt+m", shot: "mod+alt+a", talk: "control", lang: "zh-CN", channel: "stable" };
const KEY = "mark.settings";
const mac = platform.os === "macos";

export const prefs = signal<Prefs>(DEFAULTS);

function valid(raw: unknown): Partial<Prefs> {
  const p = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Partial<Prefs> = {};
  if (typeof p.start === "string" && p.start && !conflictOf(p.start, "start")) out.start = p.start;
  if (typeof p.shot === "string" && p.shot && !conflictOf(p.shot, "shot") && canonical(p.shot) !== canonical(out.start ?? DEFAULTS.start)) out.shot = p.shot;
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
  void Storage.setItem(KEY, JSON.stringify(next));
}
export const resetPref = (name: keyof Prefs) => savePrefs({ [name]: DEFAULTS[name] });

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
// 系统级快捷键的名字与现在的写法：录一个时要避开其余几个
const LABELS: Record<ShortcutName, string> = { start: "开始标注", shot: "截图" };

/** stroke 不能用时给一句为什么；能用为 null。name 为正在录的那一个（它现在的写法不算冲突）。 */
export function conflictOf(stroke: string, name: ShortcutName): string | null {
  const c = canonical(stroke);
  const parts = c.split("+");
  const key = parts.pop()!;
  if (!key || ORDER.includes(key)) return "还差一个主键";
  if (!mac && parts.includes("cmd")) return "Win 键的组合归系统";
  if (!parts.some((m) => m === "mod" || m === "ctrl" || m === "alt"))
    return mac ? "要带 ⌘、⌥ 或 ⌃：单按一个键会挡住打字" : "要带 Ctrl 或 Alt：单按一个键会挡住打字";
  for (const [other, label] of Object.entries(LABELS) as [ShortcutName, string][])
    if (other !== name && canonical(prefs()[other]) === c) return `已是 Mark 的「${label}」`;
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
  savePrefs({ [name]: canonical(stroke) });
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
//  系统级快捷键（开始标注、截图）：按设置注册；改了就换；录制中先让出来
// ============================================================================

// 注册失败时的一句话（按名字），设置里与提示条都用
export const taken = signal<Partial<Record<ShortcutName, string>>>({});
const FALLBACK: Record<ShortcutName, string> = { start: "点把手开始", shot: "点把手上的截图" };
/** 注册 prefs()[name]。返回 sync（按设置重新注册）与 stop。只在正式运行（global）时调用。 */
export function armShortcut(name: ShortcutName, run: () => void, report: (text: string) => void) {
  let alive = true;
  let held: string | null = null;
  let busy = Promise.resolve();
  const sync = () => {
    const want = recording() ? null : prefs()[name];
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
        report(`${keymap.label(want)} 被占用，${FALLBACK[name]}`);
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
