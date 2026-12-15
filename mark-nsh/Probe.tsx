/**
 * [INPUT]: 依赖 os.native.ts 的真实系统层、os.mock.ts（只借它的内存项目文件夹）、system 的 install、Mark 的 launch、
 *           pick 的拾取状态、悬停与开始、snip 与 pin 的截图与钉图状态、ui 的提示与审阅下拉、geometry 的 anchorNear、Composer 的尺寸、NSH 的 effect。
 * [OUTPUT]: 真机验收入口（proof/run.mjs 打包运行）：读屏、冻结截图、识字、拿键盘都是真的；项目文件夹在内存里，
 *           根在 /tmp/mark-proof（截图照常写到那里），不碰用户的 ~/Mark（旧版 ~/Documents/Mark）与设置，也不搬家。
 *           不注册 ⌥⌘M（用户自己的 Mark 在用）；启动后自动开始拾取一次，之后由驱动脚本点把手上的「标注」再开始；
 *           左下角一个小按钮 probe-keep 代替快捷键：开始拾取并留着项目面板（验收批注 Mark 自己的面板）。
 *           剪贴板只在截图验收里碰：复制截图时放上去并读回核对（之前不读）；clipboardImage（同步与后台）改截夹具窗口左上一角；验收脚本也不按 ⌘V。日志只记夹具里的名字与文字。
 *           每一步在标准输出打一行 PROOF {json}（带毫秒时间戳 t）：拾取开关、草稿、输入框位置、打的字、记下的批注、拿键盘的结果、
 *           草稿里合成一条的几个元素与 ⌘ 拖的箭头、冻结与切图、识字与框内元素、显示器可见区、悬停的元素、提示条、空回车的提醒、审阅下拉开关、删除，
 *           框文字的预读（夹具的行；夹具标题带「慢识字」时故意慢 SLOW_OCR）、拖动中高亮几段、框旁的「正在识别 / 没读到」与它的位置，
 *           看门狗（真的）：⌃⌥⇧H / ⌃⌥⇧G 让界面线程忙 HANG / HANG_SHORT 毫秒、⌃⌥⇧J 堵住主线程 BLOCK 毫秒，被救时记 rescued；
 *           截图（真的：截屏、写图、复制后在本进程读回刚放上剪贴板的那张核对像素；导出的图另存到 /tmp/mark-proof/s20-export-N.png）、选区与标注、钉图的范围缩放与透明度，
 *           按住说话的键（真的）与开始、停止听写（替身给固定一句 SPOKEN，不开麦克风、不弹授权框），拖把手的影子（位置、收起几成、朝向、磁吸）与落点（每次启动先清掉把手的位置，从默认处起），拍改后图（真的：找回夹具窗口单独截）。
 * [POS]: 只给 proof/ 的夹具验收用，不进正式包（正式入口是 App.tsx）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { effect, keymap, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import { COMPOSER, composerSize } from "./Composer";
import { C } from "./design";
import { ghost, landing, screens } from "./dock";
import { anchorNear, center, screenAt } from "./geometry";
import { launch, Mark } from "./Mark";
import type { MarkOS, MarkOSAsync } from "./os";
import { createMockOS } from "./os.mock";
import { os, osAsync } from "./os.native";
import { chosen, draft, hovered, nudge, picking, reading, say, selecting, start, textLines, textOn, whisper } from "./pick";
import { focusedPin, pinRect, pins } from "./pin";
import { busy, menu, sel, session, shapes, tool } from "./snip";
import { whisperAt } from "./Stage";
import { talk } from "./talk";
import { install } from "./system";
import { review, toast } from "./ui";

const ROOT = "/tmp/mark-proof";
const FIRST = 600; // 启动后隔多久开始第一次拾取（不是界面动效，不走设计变量）
const PASTE = { w: 240, h: 160 }; // 当作剪贴板图片截的夹具一角
const SLOW_OCR = 2500; // 夹具标题带「慢识字」时识字多等这么久：验收识字途中按 Esc（不是界面动效，不走设计变量）
const log = (what: string, data: unknown) => console.log("PROOF " + JSON.stringify({ what, t: Date.now(), ...((data as object) ?? {}) }));

// 系统能力用真的，项目文件夹用内存里的（根在 /tmp）。按住说话：键是真的（读系统的键盘状态），
// 听写用替身（固定一句话），验收时不开麦克风、不弹授权框
const SPOKEN = "把按钮改成蓝色";
const HANG = 6000; // 看门狗验收：界面线程一直不回来（看门狗收起拾取层后再等 3 秒就退出进程）
const HANG_SHORT = 3000; // 看门狗验收：界面线程停摆一会儿（收起之后回来，得知被救过）
const BLOCK = 4000; // 看门狗验收：主线程堵多久
const folders = createMockOS({ speech: { words: SPOKEN } });
folders.setRoot(ROOT);
// 只记夹具里的名字与文字：大框与悬停可能碰到夹具后面用户自己的窗口，那些内容不进日志
const FIXTURE = "MarkFixture";
// 批注 Mark 自己（面板、把手）的也照记：那是 Mark 自己的界面，不是用户的内容
const ours = (t: { app?: { name: string; bundle?: string } } | undefined) => t?.app?.name === FIXTURE || t?.app?.bundle === "dev.stem.mark";
// 不读用户的剪贴板：截正在批注的夹具窗口左上一角，当作剪贴板里的图（同步与后台两条路都走这里）
function fakeClipboard(dest: string) {
  const d = draft();
  const win = d && ours(d.target) ? d.target.window?.frame : undefined;
  const shot = win ? os.capture({ x: win.x, y: win.y, ...PASTE }, dest) : null;
  log("clipboardImage", { dest, shot });
  return shot;
}
let lastKey = { held: false, alone: false };
const sync: MarkOS = {
  permissions: () => os.permissions(),
  openPermissionSettings: (kind) => os.openPermissionSettings(kind),
  pointer: () => os.pointer(),
  hitTest: (p) => os.hitTest(p),
  selectedText: () => os.selectedText(),
  capture: (rect, dest, opts) => os.capture(rect, dest, opts),
  clipboardImage: (dest) => fakeClipboard(dest),
  readText: (rect) => os.readText(rect),
  dropFrozen: (id) => {
    log("dropFrozen", { id });
    os.dropFrozen(id);
  },
  sourceDir: () => os.sourceDir(),
  ownPid: () => os.ownPid(),
  snipDir: () => os.snipDir(),
  root: () => folders.root(),
  setRoot: (path) => folders.setRoot(path),
  migrateRoot: () => null, // 验收不碰用户的根目录
  projects: () => folders.projects(),
  createProject: (name) => folders.createProject(name),
  renameProject: (path, name) => folders.renameProject(path, name),
  items: (path) => folders.items(path),
  saveItem: (path, item) => {
    const saved = folders.saveItem(path, item);
    log("saved", { path, item: ours(saved.target) ? saved : { n: saved.n, kind: saved.kind, shots: saved.shots, outside: true } });
    return saved;
  },
  deleteItem: (path, n) => {
    log("deleted", { path, n });
    return folders.deleteItem(path, n);
  },
  deleteShot: (path, shot) => folders.deleteShot(path, shot),
  reveal: (path) => log("reveal", { path }),
  pushKey: (key) => {
    const k = os.pushKey(key);
    if (k.held !== lastKey.held || k.alone !== lastKey.alone) log("pushKey", k);
    lastKey = k;
    return k;
  },
  heard: () => folders.heard(),
  moveProjects: (from, to) => folders.moveProjects(from, to),
  cloudPlace: (path) => folders.cloudPlace(path),
  // 看门狗是真的：报平安照常报，被救时记一笔
  overlayBeat: (up) => {
    const rescued = os.overlayBeat(up);
    if (rescued) log("rescued", {});
    return rescued;
  },
  blockMainForTest: (ms) => os.blockMainForTest(ms),
};
let exported = 0;
const later: MarkOSAsync = {
  ...osAsync,
  takeKeyboard: async (frame) => {
    const key = await osAsync.takeKeyboard(frame);
    log("takeKeyboard", { frame, key });
    return key;
  },
  clipboardImage: async (dest) => fakeClipboard(dest),
  listen: async (langs) => {
    log("listen", { langs });
    return folders.listen(langs);
  },
  stopListening: async () => {
    const h = folders.stopListening();
    log("stopListening", { text: h.text });
    return h;
  },
  // 每次悬停读屏读到的最深元素：夹具外的只记角色与范围，不记名字
  hitTest: async (p) => {
    log("hitAsk", { p });
    const t = await osAsync.hitTest(p);
    const e = t.chain[0];
    log("hit", { p, role: e?.role, label: ours(t) ? e?.label : "(夹具外)", frame: e?.frame, depth: t.chain.length });
    return t;
  },
  freeze: async (at, opts) => {
    const id = await osAsync.freeze(at, opts);
    log("freeze", { at, id });
    return id;
  },
  readText: async (rect) => {
    log("readText", { rect });
    const read = await osAsync.readText(rect).catch((e) => (log("readText", { error: String(e) }), Promise.reject(e)));
    log("readText", { rect, chars: read.text.length });
    return read;
  },
  textLayout: async (rect) => {
    const slow = !!hovered()?.target.window?.title?.includes("慢识字");
    log("textLayout", { rect, slow });
    if (slow) await new Promise((r) => setTimeout(r, SLOW_OCR));
    const read = await osAsync.textLayout(rect).catch((e) => (log("textLayout", { error: String(e) }), Promise.reject(e)));
    log("textLayout", { rect, lines: read.lines.length });
    return read;
  },
  elementsIn: async (rect) => {
    log("elementsIn", { rect });
    const found = await osAsync.elementsIn(rect).catch((e) => (log("elementsIn", { error: String(e) }), Promise.reject(e)));
    log("elementsIn", { rect, count: found.length });
    return found;
  },
  reshoot: async (spec) => {
    const shot = await osAsync.reshoot(spec).catch((e) => (log("reshoot", { error: String(e) }), Promise.reject(e)));
    log("reshoot", { title: spec.title, area: spec.area, dest: spec.dest, found: !!shot, pixels: shot?.pixels });
    return shot;
  },
  keepFrozen: async (id, spec) => {
    const shots = await osAsync.keepFrozen(id, spec);
    log("keepFrozen", { id, spec, shots });
    return shots;
  },
  // 截图（真的）：截下的整屏只在缓存里，不进日志；导出的图另存一份到 /tmp/mark-proof 供验收看
  snapScreen: async (at, dir) => {
    const snap = await osAsync.snapScreen(at, dir);
    log("snapScreen", { frame: snap.frame, scale: snap.scale, dir });
    return snap;
  },
  writePng: async (bytes, dest) => {
    const shot = await osAsync.writePng(bytes, dest);
    const copy = await osAsync.writePng(bytes, `${ROOT}/s20-export-${++exported}.png`);
    log("writePng", { dest, pixels: shot.pixels, copy: copy.path });
    return shot;
  },
  // 复制（真的，会换掉剪贴板里的东西）：放上去之后在本进程里读回刚放的那张，核对像素；之前不读剪贴板
  copyPng: async (path) => {
    await osAsync.copyPng(path);
    const back = os.clipboardImage(`${ROOT}/s20-pasteboard.png`);
    log("copyPng", { path, pasteboard: back?.pixels ?? null });
  },
};
install(sync, later);
// 把手每次从默认位置起：上一次验收可能把它拖成了角上的细条（先于 Mark 启动时读位置发出）
void Storage.removeItem("mark.dock");
// 验收用的小按钮：像按快捷键那样开始拾取并留着项目面板（Probe 不注册快捷键，也不向别的应用发组合键）。
// 放在主屏左下角，不挡夹具；驱动按 AX 标识按它
const KEEP = { x: 16, y: 800, w: 120, h: 28 };
function ProbeRoot() {
  return (
    <>
      <Mark />
      <Window
        id="probe-controls"
        kind="popup"
        title="MarkProbe"
        frame="none"
        level="floating"
        activate={false}
        focusable={false}
        open
        defaultPosition={{ x: KEEP.x, y: KEEP.y }}
        defaultSize={{ width: KEEP.w, height: KEEP.h }}
      >
        <View
          testID="probe-keep"
          role="button"
          accessibilityLabel="开始拾取并留着面板"
          onPress={() => void start({ selection: true, keepPanel: true })}
          style={{ flex: 1, backgroundColor: C.lineStrong }}
        />
      </Window>
    </>
  );
}
launch(ProbeRoot, { shortcut: false });
// 看门狗验收（驱动只向验收用的 Mark 按这几组键）：⌃⌥⇧H / ⌃⌥⇧G 让界面线程忙 HANG / HANG_SHORT（界面停摆，不再报平安）；
// ⌃⌥⇧J 堵住主线程 4 秒（系统层只在 MARK_WATCHDOG_TEST=1 时照做，看门狗应退出进程）
function hang(ms: number) {
  log("hang", { ms });
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // 忙等：模拟界面线程停摆
  }
  log("hangOver", {});
}
keymap.bind("ctrl+alt+shift+h", () => hang(HANG), { scope: "app", when: "always", overFocused: true });
keymap.bind("ctrl+alt+shift+g", () => hang(HANG_SHORT), { scope: "app", when: "always", overFocused: true });
keymap.bind("ctrl+alt+shift+j", () => log("blockMain", { ok: os.blockMainForTest(BLOCK) }), { scope: "app", when: "always", overFocused: true });

// 拾取开关；启动后自动开始一次
setTimeout(() => void (picking() ? undefined : start()), FIRST);
effect(() => log("picking", { on: picking() }));
// 悬停高亮的是哪个元素、提示条、审阅下拉
effect(() => {
  const c = chosen();
  const mine = ours(hovered()?.target);
  log("hovered", c ? { role: c.role, label: mine ? c.label : "(夹具外)", frame: c.frame } : { none: true });
});
effect(() => log("toast", { text: toast() }));
effect(() => log("review", { open: review() }));
effect(() => log("nudge", { on: nudge() }));
effect(() => log("textOn", { on: textOn(), reading: reading() }));
// 预读好的屏上文字：夹具的才记行（文字与位置），别的窗口只记行数
effect(() => {
  const l = textLines();
  if (!l) return;
  const lines = l.app === FIXTURE ? l.lines.map((x) => ({ text: x.text, ...x.frame, cuts: x.cuts?.length })) : undefined;
  log("layout", { rect: l.rect, count: l.lines.length, lines });
});
// 拖动中高亮成几段
effect(() => {
  const n = selecting()?.fragments.length ?? 0;
  if (n) log("selecting", { fragments: n });
});
// 框旁的一句话：正在识别 / 没读到（写的什么、摆在哪儿）
effect(() => {
  const w = whisper();
  if (!w) return log("miss", { on: false });
  const s = screenAt(screens(), center(w.near));
  log(w.busy ? "busy" : "miss", { on: true, text: w.text, at: whisperAt(w, s.visible), area: !!w.scene });
});
effect(() => {
  const d = draft();
  if (!d) return log("draft", { open: false });
  const s = screenAt(screens(), center(d.rect));
  const size = composerSize(d);
  const tallest = composerSize(d, COMPOSER.line * COMPOSER.lines);
  const at = anchorNear(d.rect, size, s.visible, tallest.h);
  const who = ours(d.target) ? { target: d.target.app?.name, window: d.target.window, text: d.text } : { target: "(夹具外)" };
  const move = d.moveTo ? { from: d.moveTo.from, to: d.moveTo.to, onto: ours(d.target) ? d.moveTo.onto?.label : undefined } : undefined;
  log("draft", { open: true, kind: d.kind, rect: d.rect, composer: { ...at, ...size }, fragments: d.marks?.length, parts: d.targets?.length, move, ...who });
});
effect(() => log("say", { text: say() }));
// 按住说话：正在听或没听成（波形的响度不记）
effect(() => {
  const t = talk();
  log("talk", t ? (t.listening ? { listening: true } : { listening: false, error: t.error }) : { off: true });
});
// 显示器的可见区变化（程序坞、菜单栏显隐）：拾取层不应因此重建
effect(() => log("screens", { list: screens().map((s) => ({ id: s.id, frame: s.frame, visible: s.visible })) }));
// 拖把手：影子的位置、收起到几成、展开朝向、被哪条边吸住几成；落定到哪
effect(() => {
  const g = ghost();
  if (!g) return;
  const pull = g.pull ? { edge: g.pull.edge, e: Math.round(g.pull.e * 1000) / 1000, corner: g.pull.corner } : undefined;
  log("ghost", { x: g.x, y: g.y, w: g.w, h: g.h, fold: g.fold, side: g.side, pull });
});
effect(() => {
  const l = landing();
  if (l) log("landing", { to: l.to });
});
// 截图：开没开、截下的画面到没到、选区、工具、画了什么；钉图：每张的范围、缩放、透明度，拿着键盘的是哪张
effect(() => {
  const s = session();
  log("snip", s ? { on: true, snap: !!s.snap, sel: sel(), tool: tool(), menu: menu(), shapes: shapes().map((x) => x.kind), busy: busy() } : { on: false });
});
effect(() => log("pins", { list: pins().map((p) => ({ id: p.id, rect: pinRect(p), at: p.at, zoom: p.zoom, opacity: p.opacity })), focused: focusedPin() }));

