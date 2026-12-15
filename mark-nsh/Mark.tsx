/**
 * [INPUT]: 依赖 Stage / Handle / Library / Review / Settings 五类窗口，pick 的开始与退出，talk 的读键开关，guard 的看门狗报平安，dock 的恢复，importer 的旧数据迁移，
 *           projects 的当前项目与搬家后的路径更新，system 的 migrateRoot（旧根目录搬到 ~/Mark），prefs 的设置（读设置、开始标注的快捷键、录制中让键、设置窗口开关），
 *           ui 的提示与固定快捷键，design 的纸面，NSH 的 mount、keymap、platform 与 nsh/desktop 的托盘、应用菜单、全局快捷键。
 * [OUTPUT]: 提供 Mark（全部窗口的根，Probe 在外面再包一层）、launch(root, { global, shortcut })：挂载全部窗口，绑定 Esc、↑↓、⌘Z（撤销这次刚记下的一条，Windows 为 Ctrl+Z）、
 *           ⌘V（文件夹页粘贴图片）、⌘,（设置，Windows 为 Ctrl+,；拾取中先退出拾取）与开始标注（设置里可改，默认 ⌥⌘M / Ctrl+Alt+M，开着的面板留着）；
 *           录快捷键时这些应用内快捷键都把按键交给录制（appKey），Esc 只取消录制。
 *           接 mark://reshoot 链接（after 的 openLink：拍改后图），拾取中另注册系统级 Esc（退出即注销）并读按住说话的键（talk），盖满整屏的层开着时向系统层的看门狗报平安（guard），
 *           global 为 false 时不注册系统级快捷键，shortcut 为 false 时只不注册开始标注（改了设置即换，录制中让出来）；
 *           macOS 的应用菜单（标准菜单加「设置…」），菜单栏图标（开始批注、项目、设置…、退出），完成启动（先读设置，再把旧的 ~/Documents/Mark 搬到 ~/Mark，提示一次）。另供 ToastChip、toastAt 给预览铺用。
 * [POS]: Mark 的装配点。App.tsx 与 Preview.tsx 只差在用哪一个系统层，二者都调用这里。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { effect, keymap, mount, platform, Text, UrlScheme, View, type JSX, type KeyBindingOptions } from "nsh";
import { openLink } from "./after";
import { Application, GlobalShortcut, Menu, Tray, Window } from "nsh/desktop";
import { C, F, paper, R, T } from "./design";
import { dock, restoreDock, screens } from "./dock";
import { clampRect, screenAt, center } from "./geometry";
import { HandleWindow } from "./Handle";
import { importLegacy } from "./importer";
import { escapeLibrary, LibraryWindow, pasteIntoFolder } from "./Library";
import { escapeReview, ReviewWindow } from "./Review";
import { armStart, cancelRecording, loadPrefs, openSettings, prefs, recording, takeStroke } from "./prefs";
import { SettingsWindow } from "./Settings";
import { picking, start, step, stop, undo } from "./pick";
import { guardOverlay } from "./guard";
import { loadCurrent, refresh, rootMoved } from "./projects";
import { Stages } from "./Stage";
import { unwatchTalk, watchTalk } from "./talk";
import { os } from "./system";
import { notify, openLibrary, PREFS, toast, UNDO } from "./ui";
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
  if (recording()) cancelRecording();
  else if (picking()) stop();
  else if (!escapeReview()) escapeLibrary();
}
// 系统级 Esc：只在拾取中注册，退出即注销。万一拾取层没拿到键盘（别的应用不让），Esc 也一定退得出来
function escapeWhilePicking() {
  let held = false;
  effect(() => {
    if (picking() && !held) {
      held = true;
      void GlobalShortcut.register("escape", () => escape("global")).catch(() => false);
    } else if (!picking() && held) {
      held = false;
      GlobalShortcut.unregister("escape");
    }
  });
}
// 按住说话：只在拾取中读键
function talkWhilePicking() {
  effect(() => (picking() ? watchTalk() : unwatchTalk()));
}
// 输入法与前台窗口有时把同一次按键派发两遍，220ms 内只算一次
let lastShortcut = 0;
function shortcut() {
  const now = Date.now();
  if (now - lastShortcut < 220) return;
  lastShortcut = now;
  if (picking()) stop();
  else void start({ selection: true, keepPanel: true });
}

// 设置：拾取中先退出拾取（拾取层盖着屏幕），再开设置窗口
function showSettings() {
  if (picking()) stop();
  openSettings();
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

async function boot(global: boolean) {
  await loadPrefs();
  // 系统级的开始标注：读完设置再注册，改了设置即换，录制中让出来
  if (global) {
    const start = armStart(shortcut, notify);
    effect(() => start.sync());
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
  // 开始标注：跟着设置换键
  effect(() => appKey(prefs().start, shortcut));
  // 设置：Mark 的任何一扇窗口有焦点时（面板、输入框、审阅下拉、拾取层）
  appKey(PREFS, showSettings, { when: "always", overFocused: true });
  // ↑↓ 只在没有输入框获得焦点时调整粒度
  appKey("up", () => step(1), { when: "notEditing" });
  appKey("down", () => step(-1), { when: "notEditing" });
  // 没有输入框获得焦点时粘贴：项目文件夹页里一张图自成一条；输入框里的粘贴各自处理
  appKey("mod+v", pasteIntoFolder, { when: "notEditing" });
  // Mark 有焦点（面板、拾取层）且没有在打字时撤销：输入框里的 ⌘Z 仍归输入框
  appKey(UNDO, undo, { when: "notEditing" });
  if (options.global !== false) escapeWhilePicking();
  talkWhilePicking();
  guardOverlay();
  appMenu();
  Application.on("reopen", () => openLibrary());
  // mark://reshoot?project=<组>：Agent 改完打开它，Mark 拍改后图。链接谁都能造，openLink 只认已有的组
  UrlScheme.on("open", ({ url }) => void openLink(url));
  // 托盘跟着设置里的快捷键写
  effect(() =>
    Tray.set({
      icon,
      tooltip: `Mark · ${keymap.label(prefs().start)}`,
      menu: [
        { label: "开始批注", shortcut: prefs().start, onSelect: () => start({ selection: true }) },
        { label: "项目", onSelect: () => openLibrary() },
        { label: "设置…", shortcut: PREFS, onSelect: showSettings },
        { type: "separator" },
        { role: "quit" },
      ],
    }),
  );
  void boot(options.global !== false && options.shortcut !== false);
}
