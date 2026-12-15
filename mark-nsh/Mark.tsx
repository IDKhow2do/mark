/**
 * [INPUT]: 依赖 Stage / Handle / Library / Review 四类窗口，pick 的开始与退出，talk 的读键开关，guard 的看门狗报平安，dock 的恢复，importer 的旧数据迁移，
 *           projects 的当前项目与搬家后的路径更新，system 的 migrateRoot（旧根目录搬到 ~/Mark），ui 的提示，design 的纸面，NSH 的 mount、keymap 与 nsh/desktop 的托盘、全局快捷键。
 * [OUTPUT]: 提供 Mark（全部窗口的根，Probe 在外面再包一层）、launch(root, { global, shortcut })：挂载全部窗口，绑定 Esc、↑↓、⌘Z（撤销这次刚记下的一条，Windows 为 Ctrl+Z）、
 *           ⌘V（文件夹页粘贴图片）与 ⌥⌘M（Windows 为 Ctrl+Alt+M，开着的面板留着），
 *           接 mark://reshoot 链接（after 的 openLink：拍改后图），拾取中另注册系统级 Esc（退出即注销）并读按住说话的键（talk），盖满整屏的层开着时向系统层的看门狗报平安（guard），global 为 false 时不注册系统级快捷键，shortcut 为 false 时只不注册 ⌥⌘M；设置菜单栏图标，完成启动（先把旧的 ~/Documents/Mark 搬到 ~/Mark，提示一次）。另供 ToastChip、toastAt 给预览铺用。
 * [POS]: Mark 的装配点。App.tsx 与 Preview.tsx 只差在用哪一个系统层，二者都调用这里。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { effect, keymap, mount, Text, UrlScheme, View, type JSX } from "nsh";
import { openLink } from "./after";
import { Application, GlobalShortcut, Tray, Window } from "nsh/desktop";
import { C, F, paper, R, T } from "./design";
import { dock, restoreDock, screens } from "./dock";
import { clampRect, screenAt, center } from "./geometry";
import { HandleWindow } from "./Handle";
import { importLegacy } from "./importer";
import { escapeLibrary, LibraryWindow, pasteIntoFolder } from "./Library";
import { escapeReview, ReviewWindow } from "./Review";
import { picking, start, step, stop, undo } from "./pick";
import { guardOverlay } from "./guard";
import { loadCurrent, refresh, rootMoved } from "./projects";
import { Stages } from "./Stage";
import { unwatchTalk, watchTalk } from "./talk";
import { os } from "./system";
import { notify, openLibrary, SHORTCUT, toast, UNDO } from "./ui";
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
  if (picking()) stop();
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

async function boot() {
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
  keymap.bind(SHORTCUT, shortcut, { scope: "app" });
  // ↑↓ 只在没有输入框获得焦点时调整粒度
  keymap.bind("up", () => step(1), { scope: "app", when: "notEditing" });
  keymap.bind("down", () => step(-1), { scope: "app", when: "notEditing" });
  // 没有输入框获得焦点时粘贴：项目文件夹页里一张图自成一条；输入框里的粘贴各自处理
  keymap.bind("mod+v", pasteIntoFolder, { scope: "app", when: "notEditing" });
  // Mark 有焦点（面板、拾取层）且没有在打字时撤销：输入框里的 ⌘Z 仍归输入框
  keymap.bind(UNDO, undo, { scope: "app", when: "notEditing" });
  if (options.global !== false) escapeWhilePicking();
  talkWhilePicking();
  guardOverlay();
  if (options.global !== false && options.shortcut !== false)
    void GlobalShortcut.register(SHORTCUT, shortcut)
      .then((ok) => {
        if (!ok) notify(`${keymap.label(SHORTCUT)} 被占用，点把手开始`);
      })
      .catch(() => notify("快捷键注册失败，点把手开始"));
  Application.on("reopen", () => openLibrary());
  // mark://reshoot?project=<组>：Agent 改完打开它，Mark 拍改后图。链接谁都能造，openLink 只认已有的组
  UrlScheme.on("open", ({ url }) => void openLink(url));
  Tray.set({
    icon,
    tooltip: `Mark · ${keymap.label(SHORTCUT)}`,
    menu: [
      { label: "开始批注", shortcut: SHORTCUT, onSelect: () => start({ selection: true }) },
      { label: "项目", onSelect: () => openLibrary() },
      { type: "separator" },
      { role: "quit" },
    ],
  });
  void boot();
}
