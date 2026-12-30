/**
 * [INPUT]: 依赖 Stage / Handle / Library / Review / Settings 五类窗口、Snipping 的截图层与 Pinned 的钉图窗口与 Attachments 的看图（窗口、开关与换一张），pick 的开始与退出，
 *           snip 的截图（开始、Esc、收尾动作、方向键与撤销重做），pin 的钉图（关、复制、回到 100%、钉住剪贴板里的图），talk 的读键开关，guard 的看门狗报平安，dock 的恢复，importer 的旧数据迁移，
 *           update 的应用内更新（启动时查、托盘的检查更新），projects 的当前项目与搬家后的路径更新，system 的 migrateRoot（旧根目录搬到 ~/Mark），prefs 的设置（读设置、八个全局快捷键与截图里的工具键、录制中让键、设置窗口开关），pick 的文字开关，ui 的 loadStepTip（「换粒度」提示看没看过），
 *           Handle 的交出去、新建组与历史（全局快捷键借用），ui 的提示与固定快捷键，design 的纸面，NSH 的 mount、keymap、platform、appInfo、Storage（辅助功能这个版本问过没有）与 nsh/desktop 的托盘、应用菜单、全局快捷键。
 * [OUTPUT]: 提供 Mark（全部窗口的根，Probe 在外面再包一层）、launch(root, { global, shortcut })：挂载全部窗口，绑定 Esc（先关看大图，再截图、拾取、钉图菜单、拿着键盘的钉图）、看图时的 ←/→、↑↓、⌘Z（撤销这次刚记下的一条，Windows 为 Ctrl+Z）、
 *           ⌘V（文件夹页粘贴图片）、⌘,（设置，Windows 为 Ctrl+,；拾取中先退出拾取）与八个全局快捷键（设置里可改、可不设：开始标注 ⌥⌘M（开着的面板留着）、文字标注（拾取中切文字开关）、
 *           截图 ⌥W、截图并钉住、钉住剪贴板里的图（按了才读剪贴板）、交出去、新建组、打开项目面板；各自 220ms 内的重复只算一次）；
 *           截图中回车与 ⌘C 复制、⌘S 存进当前组、⇧⌘S 另存为、⌘Z / ⇧⌘Z 撤销重做、方向键挪选区（⇧ 十倍）、工具键（设置里的「截图里」，打字时归输入框）与批注这张图（默认 ⌘↩）；钉图拿着键盘时 ⌘C 复制、⌘0 回到 100%；
 *           录快捷键时这些应用内快捷键都把按键交给录制（appKey），Esc 只取消录制。
 *           接 mark://reshoot 链接（after 的 openLink：拍改后图），拾取中与截图中另注册系统级 Esc（退出即注销），Windows 选范围时也注册 ↑↓，打开输入框就释放，并读按住说话的键（talk），盖满整屏的层开着时向系统层的看门狗报平安（guard），
 *           global 为 false 时不注册系统级快捷键，shortcut 为 false 时只不注册这八个系统级快捷键（注册的改了设置即换，录制中让出来）；
 *           macOS 的应用菜单（标准菜单加「设置…」），菜单栏图标（开始批注、截图、钉住剪贴板里的图（只在点了才读剪贴板）、交出去、项目，设了快捷键的写上、设置…、检查更新（有新版本时写版本号，点了去设置）、退出），完成启动（先读设置；macOS 上没开辅助功能时每个版本第一次启动替用户打开授权那一页；开始查更新，再把旧的 ~/Documents/Mark 搬到 ~/Mark，提示一次）。另供 ToastChip、toastAt 给预览铺用。
 * [POS]: Mark 的装配点。App.tsx 与 Preview.tsx 只差在用哪一个系统层，二者都调用这里。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { appInfo, effect, keymap, mount, platform, Storage, Text, UrlScheme, View, type JSX, type KeyBindingOptions } from "nsh";
import { openLink } from "./after";
import { Application, GlobalShortcut, Menu, Tray, Window } from "nsh/desktop";
import { C, F, paper, R, T } from "./design";
import { dock, restoreDock, screens } from "./dock";
import { clampRect, screenAt, center } from "./geometry";
import { handOff, HandleWindow, newGroup, toggleHistory } from "./Handle";
import { importLegacy } from "./importer";
import { escapeLibrary, LibraryWindow, pasteIntoFolder } from "./Library";
import { escapeReview, ReviewWindow } from "./Review";
import { armShortcut, cancelRecording, GLOBAL_KEYS, keyOf, loadPrefs, openSettings, recording, SNIP_KEYS, takeStroke, type GlobalKey } from "./prefs";
import { SettingsWindow } from "./Settings";
import { closeViewer, stepViewer, viewing, ViewerWindow } from "./Attachments";
import { draft, picking, start, step, stop, toggleText, undo } from "./pick";
import { closePin, copyPin, focusedPin, pinClipboard, pinMenu, resetPin } from "./pin";
import { PinMenuWindow, PinWindows } from "./Pinned";
import { finish, nudge, pickTool, redoInk, snipEscape, snipping, startSnip, undoInk } from "./snip";
import { SnipWindow } from "./Snipping";
import { guardOverlay } from "./guard";
import { loadCurrent, refresh, rootMoved } from "./projects";
import { Stages } from "./Stage";
import { unwatchTalk, watchTalk } from "./talk";
import { os } from "./system";
import { loadStepTip, notify, openLibrary, PREFS, toast, UNDO } from "./ui";
import { checkUpdate, newVersion, startUpdates, updateLine } from "./update";
import icon from "./icons/pen-tool.svg";

const TOAST = { w: 300, h: 34 };
// 提示条出现在把手正下方（贴底时在上方）
export function toastAt() {
  const r = dock().rect;
  const v = screenAt(screens(), center(r)).visible;
  const below = r.y + r.h + 10 + TOAST.h < v.y + v.h;
  return clampRect({ x: r.x + r.w / 2 - TOAST.w / 2, y: below ? r.y + r.h + 10 : r.y - 10 - TOAST.h, ...TOAST }, v, 8);
}
export function ToastChip() {
  return (
    <View style={{ width: TOAST.w, height: TOAST.h, alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
      <View style={{ ...paper(R.pill), height: 28, paddingHorizontal: 12, justifyContent: "center" }}>
        <Text testID="toast" style={{ fontFamily: F.ui, fontSize: T.caption, color: C.ink, numberOfLines: 1 }}>
          {toast()}
        </Text>
      </View>
    </View>
  );
}

function ToastWindow() {
  const place = toastAt;
  effect(() => {
    if (!toast()) return;
    const at = place();
    Window.get("toast")?.setBounds({ origin: { x: at.x, y: at.y } });
  });
  const at = place();
  return (
    <Window
      id="toast"
      kind="popup"
      title="Mark"
      frame="none"
      transparent
      shadow={false}
      level="aboveDock"
      workspaces="all"
      activate={false}
      focusable={false}
      pointerEvents="none"
      open={!!toast()}
      defaultPosition={{ x: at.x, y: at.y }}
      defaultSize={{ width: TOAST.w, height: TOAST.h }}
    >
      <ToastChip />
    </Window>
  );
}

export function Mark() {
  return (
    <>
      <Stages />
      <HandleWindow />
      <LibraryWindow />
      <ReviewWindow />
      <SettingsWindow />
      <ViewerWindow />
      <SnipWindow />
      <PinWindows />
      <PinMenuWindow />
      <ToastWindow />
    </>
  );
}

// 一次 Esc：拾取中退出拾取（已确认的都在文件夹里），否则先退审阅下拉里的改字、再收下拉，再退面板编辑、关面板。
// 应用内绑定与拾取中的系统级 Esc 可能同时收到同一次按键：另一路在 220ms 内又来一次，算同一次。同一路连按照常生效
let last = { from: "", at: 0 };
function escape(from: "app" | "global" = "app") {
  const now = Date.now();
  const twin = last.from !== from && now - last.at < 220;
  last = { from, at: now };
  if (twin) return;
  if (viewing()) closeViewer();
  else if (recording()) cancelRecording();
  else if (snipEscape()) return;
  else if (picking()) stop();
  else if (pinMenu()) pinMenu.set(null);
  else if (focusedPin()) closePin(focusedPin()!);
  else if (!escapeReview()) escapeLibrary();
}
// 系统级 Esc：只在拾取中与截图中注册，退出即注销。万一拾取层没拿到键盘（别的应用不让），Esc 也一定退得出来
function escapeWhilePicking() {
  let held = false;
  effect(() => {
    const busy = picking() || snipping();
    if (busy && !held) {
      held = true;
      void GlobalShortcut.register("escape", () => escape("global")).catch(() => false);
    } else if (!busy && held) {
      held = false;
      GlobalShortcut.unregister("escape");
    }
  });
}
// Windows 的透明拾取层不一定有焦点。只在选范围时临时接收方向键，输入批注时交回编辑器。
function arrowsWhilePicking() {
  let held = false;
  effect(() => {
    const active = picking() && !draft() && !recording();
    if (held === active) return;
    held = active;
    for (const key of ["up", "down"] as const) {
      if (active) {
        void GlobalShortcut.register(key, () => {
          if (held) step(key === "up" ? 1 : -1);
        }).catch(() => false);
      } else {
        GlobalShortcut.unregister(key);
      }
    }
  });
}
// 按住说话：只在拾取中读键
function talkWhilePicking() {
  effect(() => (picking() ? watchTalk() : unwatchTalk()));
}
// 输入法与前台窗口有时把同一次按键派发两遍（应用内与系统级也可能各来一次）：每个快捷键 220ms 内只算一次
function once(run: () => void) {
  let last = 0;
  return () => {
    const now = Date.now();
    if (now - last < 220) return;
    last = now;
    run();
  };
}
// 全局快捷键各做什么。截图中只认截图的那几个以外的不打断截图
const GLOBAL_ACTIONS: Record<GlobalKey, () => void> = {
  start: once(() => {
    if (snipping()) return;
    if (picking()) stop();
    else void start({ selection: true, keepPanel: true });
  }),
  // 文字标注：拾取中就切文字开关，否则直接按文字开始
  textMark: once(() => {
    if (snipping()) return;
    if (picking()) toggleText();
    else void start({ text: true, keepPanel: true });
  }),
  // 截图：截图中再按一次不另开
  shot: once(() => void (snipping() || startSnip())),
  shotPin: once(() => void (snipping() || startSnip({ pin: true }))),
  // 只在按了才读剪贴板
  pinClip: once(() => void pinClipboard()),
  handOff: once(() => void handOff()),
  newGroup: once(newGroup),
  library: once(toggleHistory),
};
// 截图中的键：回车与 ⌘C 复制，⌘S 存进当前组，⇧⌘S 另存为，⇧⌘Z 重做，方向键挪选区（⇧ 十倍）。⌘Z 与 ↑↓ 在 launch 里按状态分派
function snipKeys() {
  effect(() => {
    if (!snipping()) return;
    const opts = { scope: "app", when: "always", overFocused: true } as const;
    const typingOk = { scope: "app", when: "notEditing", overFocused: true } as const;
    const off = [
      keymap.bind("enter", () => void finish("copy"), typingOk),
      keymap.bind("mod+c", () => void finish("copy"), typingOk),
      keymap.bind("mod+s", () => void finish("save"), opts),
      keymap.bind("shift+mod+s", () => void finish("saveAs"), opts),
      keymap.bind("shift+mod+z", redoInk, typingOk),
      keymap.bind("left", () => nudge(-1, 0), typingOk),
      keymap.bind("right", () => nudge(1, 0), typingOk),
      keymap.bind("shift+left", () => nudge(-10, 0), typingOk),
      keymap.bind("shift+right", () => nudge(10, 0), typingOk),
      keymap.bind("shift+up", () => nudge(0, -10), typingOk),
      keymap.bind("shift+down", () => nudge(0, 10), typingOk),
      // 工具键（设置 › 快捷键 › 截图里，可以不带修饰键）：打字时归输入框
      ...SNIP_KEYS.filter((k) => keyOf(k)).map((k) => keymap.bind(keyOf(k), () => (k === "snipMark" ? void finish("mark") : pickTool(k)), k === "snipMark" ? opts : typingOk)),
    ];
    return () => off.forEach((f) => f());
  });
  // 钉图拿着键盘时：⌘C 复制、⌘0 回到 100%（Esc 在 escape 里关它）
  effect(() => {
    const id = focusedPin();
    if (!id || snipping()) return;
    const opts = { scope: "app", when: "notEditing", overFocused: true } as const;
    const off = [keymap.bind("mod+c", () => void copyPin(id), opts), keymap.bind("mod+0", () => resetPin(id), opts)];
    return () => off.forEach((f) => f());
  });
}

// 设置：拾取中先退出拾取（拾取层盖着屏幕），再开设置窗口
function showSettings() {
  if (picking()) stop();
  openSettings();
}
// 托盘的「检查更新」：已知有新版本就打开设置去更新；否则查一次，结果写在提示条上
async function checkFromTray() {
  if (newVersion()) return showSettings();
  const s = await checkUpdate(true);
  notify(s.kind === "available" ? `有新版本 ${s.found.version}，在设置里更新` : updateLine(s));
}
// 应用内快捷键：录快捷键时把这一下交给录制（录制框拿不到被应用内快捷键截下的键）
function appKey(stroke: string, run: () => void, options: KeyBindingOptions = {}) {
  return keymap.bind(stroke, () => (recording() ? void takeStroke(stroke) : run()), { scope: "app", ...options });
}

// macOS 的菜单栏：设置窗口在前时 Mark 是前台应用，菜单栏是 Mark 的。照标准菜单排，app 菜单里加「设置…」
// Windows 的应用菜单是每扇普通窗口的菜单栏，设置窗口不要它
function appMenu() {
  if (platform.os !== "macos") return;
  Menu.setApplicationMenu([
    {
      label: "Mark",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "设置…", shortcut: PREFS, onSelect: showSettings },
        { label: newVersion() ? `有新版本 ${newVersion()}…` : "检查更新", onSelect: () => void checkFromTray() },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "编辑",
      submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }],
    },
    { label: "窗口", submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "close" }] },
  ]);
}

// 没开辅助功能时，这个版本第一次启动就替用户把 Mark 登记进系统列表（带图标）、弹系统的授权框并打开那一页，
// 用户只要把 Mark 那一行打开。每个版本只问一次：GitHub 下载的包是 ad hoc 签名，更新后授权要重开，正好再问一次
const ACCESS_ASKED = "mark.accessAsked";
async function askAccessOnce() {
  if (platform.os !== "macos" || os().permissions().accessibility) return;
  const version = `${appInfo().version ?? ""}+${appInfo().build ?? 0}`;
  if ((await Storage.getItem(ACCESS_ASKED)) === version) return;
  await Storage.setItem(ACCESS_ASKED, version);
  os().openPermissionSettings("accessibility");
}

async function boot(global: boolean) {
  await Promise.all([loadPrefs(), loadStepTip()]);
  void askAccessOnce();
  // 应用内更新：读完设置（渠道）再查，之后每 6 小时一次
  startUpdates();
  // 系统级的开始标注：读完设置再注册，改了设置即换，录制中让出来
  if (global)
    for (const name of GLOBAL_KEYS) {
      const armed = armShortcut(name, GLOBAL_ACTIONS[name], notify);
      effect(() => armed.sync());
    }
  await restoreDock();
  // 旧版的默认根目录 ~/Documents/Mark 搬到 ~/Mark（只一次；设过根目录的不动）
  try {
    const moved = os().migrateRoot();
    if (moved) {
      await rootMoved(moved.from, moved.to);
      notify("批注文件夹已搬到 ~/Mark");
    }
  } catch (e) {
    notify("批注文件夹没能搬到 ~/Mark，仍用原处" + (e instanceof Error && e.message ? " · " + e.message : ""));
  }
  try {
    const imported = await importLegacy();
    if (imported) notify(`已把 ${imported} 个旧项目导入文件夹`);
  } catch {
    notify("旧数据没能导入，原记录保留");
  }
  refresh();
  await loadCurrent();
}

// root：正式运行挂全部窗口；预览可换成把同样的部件铺在一扇窗里。
// global = false 时不注册系统级快捷键（截图用的一窗预览，免得和正在运行的 Mark 抢键）；
// shortcut = false 时只不注册 ⌥⌘M，拾取中的系统级 Esc 照旧（真机验收入口 Probe.tsx）
export function launch(root: () => JSX.Element = Mark, options: { global?: boolean; shortcut?: boolean } = {}) {
  mount(root);
  keymap.bind("escape", () => escape("app"), { scope: "app", when: "always", overFocused: true });
  // 全局快捷键在 Mark 自己有焦点时也走应用内这一路：跟着设置换键，未设置的不绑
  for (const name of GLOBAL_KEYS) effect(() => (keyOf(name) ? appKey(keyOf(name), GLOBAL_ACTIONS[name]) : undefined));
  // 设置：Mark 的任何一扇窗口有焦点时（面板、输入框、审阅下拉、拾取层）
  appKey(PREFS, showSettings, { when: "always", overFocused: true });
  // 看大图时 ←/→ 换一张（输入框有焦点也算：看图时不移光标）
  effect(() => {
    if (!viewing()) return;
    const prev = keymap.bind("left", () => stepViewer(-1), { scope: "app", when: "always", overFocused: true });
    const next = keymap.bind("right", () => stepViewer(1), { scope: "app", when: "always", overFocused: true });
    return () => (prev(), next());
  });
  // ↑↓ 只在没有输入框获得焦点时调整粒度；截图中挪选区
  appKey("up", () => (snipping() ? nudge(0, -1) : step(1)), { when: "notEditing" });
  appKey("down", () => (snipping() ? nudge(0, 1) : step(-1)), { when: "notEditing" });
  // 没有输入框获得焦点时粘贴：项目文件夹页里一张图自成一条；输入框里的粘贴各自处理
  appKey("mod+v", pasteIntoFolder, { when: "notEditing" });
  // Mark 有焦点（面板、拾取层）且没有在打字时撤销：输入框里的 ⌘Z 仍归输入框。截图中撤销的是上一笔标注
  appKey(UNDO, () => (snipping() ? undoInk() : undo()), { when: "notEditing" });
  snipKeys();
  if (options.global !== false) escapeWhilePicking();
  if (options.global !== false && platform.os === "windows") arrowsWhilePicking();
  talkWhilePicking();
  guardOverlay();
  // 有新版本时菜单里写版本号：跟着更新状态重设
  effect(appMenu);
  Application.on("reopen", () => openLibrary());
  // mark://reshoot?project=<组>：打开它，Mark 拍改后图。链接谁都能造，openLink 只认已有的组
  UrlScheme.on("open", ({ url }) => void openLink(url));
  // 托盘跟着设置里的快捷键写
  effect(() =>
    Tray.set({
      icon,
      tooltip: keyOf("start") ? `Mark · ${keymap.label(keyOf("start"))}` : "Mark",
      menu: [
        { label: "开始批注", shortcut: keyOf("start") || undefined, onSelect: () => start({ selection: true }) },
        { label: "截图", shortcut: keyOf("shot") || undefined, onSelect: () => void startSnip() },
        { label: "钉住剪贴板里的图", shortcut: keyOf("pinClip") || undefined, onSelect: () => void pinClipboard() },
        { label: "交出去", shortcut: keyOf("handOff") || undefined, onSelect: () => void handOff() },
        { label: "项目", shortcut: keyOf("library") || undefined, onSelect: () => openLibrary() },
        { label: "设置…", shortcut: PREFS, onSelect: showSettings },
        { label: newVersion() ? `有新版本 ${newVersion()}…` : "检查更新", onSelect: () => void checkFromTray() },
        { type: "separator" },
        { role: "quit" },
      ],
    }),
  );
  void boot(options.global !== false && options.shortcut !== false);
}
