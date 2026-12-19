/**
 * [INPUT]: 依赖 os.mock.ts 的内存替身与假屏幕、system 的 install、Mark 的 launch 与提示条、dock 的屏幕替换、
 *           Stage / Handle / Library / Review / Settings 的部件，prefs 的设置窗口开关与开机启动的接缝，update 的更新源接缝，NSH Storage、displays、Window。
 * [OUTPUT]: 预览与测试入口：总是跑在替身上，不碰真实系统。Storage 开关：
 *           preview.seed = "none" 从空白开始（否则预置两个示例项目）；preview.selection 假装前台选中了这段字；
 *           preview.trace 记录拖动的逐步耗时；preview.clipboardImage 假装剪贴板里有一张图；preview.noAccess 假装没开辅助功能；
 *           preview.windowGone 拍改后图时示例窗口已关；preview.say 输入框一出现就写好这句（截图时不能打字）；preview.paste = N 写好之后再粘上 N 张图（替身剪贴板，截图时不能按 ⌘V）；preview.step 悬停一出现就变粗一级，之后每秒来回换一级（截图时不能按 ↑，小签上一直露着层级）；preview.talk 输入框一出现就摆出「正在听」（"error" 时摆出没授权）；preview.legacyRoot 项目还在旧的 ~/Documents/Mark（启动时搬家）；preview.folder 选文件夹时「用户」选的路径；preview.syncedDocuments 假装开着 iCloud「桌面与文稿」同步；preview.items = N 另建一组 N 条（看件数角标）；
 *           preview.saveAs 截图另存为时「用户」选的路径；截图的导出换成只有 PNG 头的替身（fakePng：无头里没有离屏画布），收到的标注记在 Storage "mock.render"，showcase 里截图层与钉图也铺在窗里；
 *           preview.update 为 JSON，换上不联网的更新源替身（{version, notes, fail, steps}，fail 选一步出错；做过的步骤记在 Storage "mock.update"）；
 *           preview.permissions 为 JSON，假装这几项授权的现状（如 {"microphone":false}）；preview.settings 启动后打开设置窗口；
 *           开机启动换成替身：现状存在 Storage "mock.login"，preview.loginFails 时改不了（像开发版那样被系统拒绝）；preview.showcase = "1" 把把手、拾取层、面板、审阅下拉和提示铺在一扇 1280×800 的窗里，画在假桌面上，供截图。
 * [POS]: nsh run Preview.tsx 直接看界面；*.test.tsx 都从这里打开 Mark。接上真实系统层以后它也不变。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { effect, Storage, Text, View } from "nsh";
import { displays, Window } from "nsh/desktop";
import { dock, frameOf, traceDrags, useScreens } from "./dock";
import type { Screen } from "./geometry";
import { HandleBody } from "./Handle";
import { LibraryPanel, libraryAt } from "./Library";
import { ReviewPanel, reviewBox } from "./Review";
import { openSettings, settings, useLoginItem } from "./prefs";
import { SETTINGS, SettingsPage } from "./Settings";
import { launch, ToastChip, toastAt } from "./Mark";
import type { Element, Rect } from "./os";
import { createMockOS, demoScreen } from "./os.mock";
import { imageNo, tokenOf } from "./attach";
import { draft, hovered, pasteShot, say, step } from "./pick";
import { talk } from "./talk";
import { StageLayer } from "./Stage";
import { install } from "./system";
import { useUpdateSource, type UpdateSource } from "./update";
import { useRenderer } from "./ink";
import { session } from "./snip";
import { SnipLayer } from "./Snipping";
import { pinRect, pins } from "./pin";
import { PinView } from "./Pinned";
import { library, review, toast } from "./ui";

const SHOWCASE: Screen = { id: "showcase", frame: { x: 0, y: 0, w: 1280, h: 800 }, visible: { x: 0, y: 24, w: 1280, h: 776 }, scale: 2 };

// ---- 假桌面：照着替身的元素树画一个普通应用，位置与读屏结果一一对应 ----
type Node = Element & { children?: Node[] };
const at = (r: Rect) => ({ position: "absolute" as const, left: r.x, top: r.y, width: r.w, height: r.h });
const DESK = { wall: "#d9dde2", glass: "#f4f5f7", chrome: "#eceef1", line: "#d5d8dd", text: "#2b2f36", dim: "#7b818b", blue: "#2f6fd6" };
function Inner(p: { node: Node; origin: { x: number; y: number } }) {
  const n = p.node;
  const r = { ...n.frame, x: n.frame.x - p.origin.x, y: n.frame.y - p.origin.y };
  const kids = (n.children ?? []).map((c) => <Inner node={c} origin={p.origin} />);
  const text = (size: number, color = DESK.text, weight: "400" | "600" = "400") => (
    <Text style={{ fontSize: size, color, fontWeight: weight, numberOfLines: 1 }}>{n.label ?? ""}</Text>
  );
  const centered = { alignItems: "center" as const, justifyContent: "center" as const };
  switch (n.role) {
    case "AXToolbar":
      return (
        <>
          <View style={{ ...at(r), backgroundColor: DESK.chrome, borderBottomWidth: 1, borderColor: DESK.line }}>
            <View style={{ position: "absolute", left: 16, top: 20, flexDirection: "row", gap: 8 }}>
              {["#ff5f57", "#febc2e", "#28c840"].map((c) => (
                <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: c }} />
              ))}
            </View>
          </View>
          {kids}
        </>
      );
    case "AXButton":
      return n.identifier === "buyButton" ? (
        <View style={{ ...at(r), ...centered, backgroundColor: DESK.blue, borderRadius: 8 }}>{text(13, "#ffffff", "600")}</View>
      ) : (
        <View style={{ ...at(r), ...centered, backgroundColor: "#ffffff", borderRadius: 7, borderWidth: 1, borderColor: DESK.line }}>{text(12)}</View>
      );
    case "AXList":
      return (
        <>
          <View style={{ ...at(r), backgroundColor: DESK.glass, borderRightWidth: 1, borderColor: DESK.line }} />
          {kids}
        </>
      );
    case "AXRow":
      return (
        <>
          <View style={{ ...at(r), borderRadius: 7, backgroundColor: n.label === "价格" ? "#e3e8f0" : "transparent" }} />
          {kids}
        </>
      );
    case "AXGroup":
      return (
        <>
          <View style={{ ...at(r), backgroundColor: "#ffffff", borderRadius: 14, borderWidth: 1, borderColor: DESK.line, boxShadow: "0 4px 14px rgba(20,30,45,0.06)" }} />
          {kids}
        </>
      );
    case "AXStaticText": {
      const big = n.label === "专业版";
      return <View style={{ ...at(r), justifyContent: "center" }}>{text(big ? 18 : n.label?.startsWith("¥") ? 15 : 14, big ? DESK.text : n.label?.startsWith("¥") ? DESK.dim : DESK.text, big ? "600" : "400")}</View>;
    }
    default:
      return <>{kids}</>;
  }
}

function Desk(p: { screen: Screen }) {
  const scene = demoScreen(p.screen.frame);
  const w = scene.window;
  return (
    <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, backgroundImage: `linear-gradient(160deg, #e6e9ee, ${DESK.wall})` }}>
      <View style={{ ...at(scene.menubar.frame), backgroundColor: "rgba(246,247,249,0.86)", flexDirection: "row", alignItems: "center", gap: 18, paddingHorizontal: 14 }}>
        {["", "示例", "文件", "编辑", "显示"].map((m, i) => (
          <Text style={{ fontSize: 12, color: DESK.text, fontWeight: i === 1 ? "600" : "400" }}>{m}</Text>
        ))}
      </View>
      <View style={{ ...at(w.frame), backgroundColor: "#ffffff", borderRadius: 12, borderWidth: 1, borderColor: DESK.line, boxShadow: "0 22px 60px rgba(20,30,45,0.22)", overflow: "hidden" }}>
        {(w.children ?? []).map((c) => (
          <Inner node={c as Node} origin={w.frame} />
        ))}
      </View>
      <View style={{ ...at(scene.corner.frame), backgroundColor: "rgba(246,247,249,0.9)", borderRadius: 12, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ fontSize: 11, color: DESK.dim }}>通知</Text>
      </View>
    </View>
  );
}

const snipOn = () => !!session();
// 截图导出替身：无头与预览里没有离屏画布，冻结的图也只是路径。给一个只有 PNG 头的字节串，宽高是选区按屏幕倍数换成的像素
export function fakePng(w: number, h: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}

// ---- 一扇窗里的 Mark：与正式窗口同一批部件，坐标就是全局坐标 ----
function Showcase() {
  const s = SHOWCASE;
  return (
    <Window id="showcase" kind="popup" title="Mark 预览" frame="none" defaultPosition={{ x: 0, y: 0 }} defaultSize={{ width: s.frame.w, height: s.frame.h }}>
      <View style={{ flex: 1, overflow: "hidden" }}>
        <Desk screen={s} />
        <StageLayer screen={s} />
        <HandleBody offset={frameOf(dock())} />
        {pins().map((pin) => (
          <View style={{ ...at(pinRect(pin)), boxShadow: "0 12px 32px rgba(20,30,45,0.28)" }}>
            <PinView pin={pin} />
          </View>
        ))}
        {snipOn() ? <SnipLayer screen={s} /> : null}
        {library() ? (
          <View style={{ position: "absolute", left: libraryAt().x, top: libraryAt().y }}>
            <LibraryPanel />
          </View>
        ) : null}
        {review() ? (
          <View style={{ position: "absolute", left: reviewBox().x, top: reviewBox().y }}>
            <ReviewPanel />
          </View>
        ) : null}
        {toast() ? (
          <View style={{ position: "absolute", left: toastAt().x, top: toastAt().y }}>
            <ToastChip />
          </View>
        ) : null}
        {settings() ? (
          <View
            style={{
              position: "absolute",
              left: (s.frame.w - SETTINGS.w) / 2,
              top: s.visible.y + (s.visible.h - SETTINGS.h) / 2,
              width: SETTINGS.w,
              height: SETTINGS.h,
              borderRadius: 12,
              overflow: "hidden",
              boxShadow: "0 22px 60px rgba(20,30,45,0.22)",
            }}
          >
            <SettingsPage />
          </View>
        ) : null}
      </View>
    </Window>
  );
}

// preview.items = N：另建一组「很多条」放 N 条（比示例项目都新，启动后就是当前组），看件数角标
function fill(mock: ReturnType<typeof createMockOS>, count: number) {
  const group = mock.createProject("很多条");
  const at = new Date().toISOString();
  for (let i = 0; i < count; i++) {
    const p = { x: mock.screen.x + 40 + i, y: mock.screen.y + 40 };
    mock.saveItem(group.path, { kind: "point", say: `第 ${i + 1} 条`, target: mock.hitTest(p), area: { ...p, w: 1, h: 1 }, shots: [], at });
  }
}

// ---- 更新源替身：不联网。preview.update 为 JSON，{channels, version, notes, fail, steps}；channels 默认 true；fail 选一步出错 ----
// check：连不上；signature：清单签名不对；download：下到一半断了；badfile：下好的包 SHA-256 不对；signer：签名与这台的 Mark 不同；install：装不上
type FakeUpdate = { channels?: boolean; version?: string; notes?: string; fail?: "check" | "signature" | "download" | "badfile" | "signer" | "install"; steps?: number };
function fakeUpdates(spec: FakeUpdate): UpdateSource {
  const ops: string[] = [];
  const log = (op: string) => (ops.push(op), void Storage.setItem("mock.update", JSON.stringify(ops)));
  const tick = () => new Promise((r) => setTimeout(r, 120));
  const found = spec.version ? { version: spec.version, notes: spec.notes ?? null, url: "https://github.com/IDKhow2do/mark/releases", canInstall: true } : null;
  return {
    channels: spec.channels ?? true,
    why: () => null,
    check: async (channel) => {
      log("check:" + channel);
      if (spec.fail === "check") throw Error("error sending request: network unreachable");
      if (spec.fail === "signature") throw Error("the manifest's signature does not verify");
      return found;
    },
    download: async (progress) => {
      log("download");
      const n = spec.steps ?? 4;
      for (let i = 1; i <= n; i++) {
        await tick();
        if (spec.fail === "download" && i === 2) throw Error("connection reset");
        if (spec.fail === "badfile" && i === n) throw Error("the archive's SHA-256 does not match the manifest");
        progress(i / n);
      }
    },
    signer: async () => (log("signer"), spec.fail === "signer" ? "新版本的签名与这台电脑上的 Mark 不同，请从源码构建更新" : null),
    install: async () => {
      log("install");
      if (spec.fail === "install") throw Error("the app cannot be replaced");
      await new Promise(() => {}); // 真的会退出并重启：停在这里
    },
  };
}

async function preview() {
  const [seed, selection, showcase, trace, clip, noAccess, words, legacy, listening, gone, folder, synced, many, permits, openPrefs, loginFails, pastes, stepUp, update, saveTo] = await Promise.all(
    [
      "preview.seed",
      "preview.selection",
      "preview.showcase",
      "preview.trace",
      "preview.clipboardImage",
      "preview.noAccess",
      "preview.say",
      "preview.legacyRoot",
      "preview.talk",
      "preview.windowGone",
      "preview.folder",
      "preview.syncedDocuments",
      "preview.items",
      "preview.permissions",
      "preview.settings",
      "preview.loginFails",
      "preview.paste",
      "preview.step",
      "preview.update",
      "preview.saveAs",
    ].map((k) => Storage.getItem(k)),
  );
  // 截图时不能打字（按键会落到别的应用）：输入框一出现就替用户写好这句
  if (words)
    effect(() => {
      if (draft() && !say()) say.set(words);
    });
  // 截图时按不了 ⌘V：写好那句之后粘上 N 张图，像在句末粘贴一样带上指代（只粘一次）
  if (pastes) {
    let pasted = false;
    effect(() => {
      if (!draft() || !say() || pasted) return;
      pasted = true;
      void (async () => {
        for (let i = 0; i < Number(pastes); i++) {
          const shot = await pasteShot();
          if (shot) say.set(say() + tokenOf(imageNo(shot)));
        }
      })();
    });
  }
  // 截图时按不了 ↑：悬停一出现就变粗一级，之后每秒在这两级间来回换（层级只露 M.crumb，真实窗口里截图赶不上一次），小签上一直露着层级
  if (stepUp) {
    let stepped = false;
    effect(() => {
      if (!hovered() || stepped) return;
      stepped = true;
      let up: 1 | -1 = 1;
      queueMicrotask(() => step(up));
      setInterval(() => step((up = up === 1 ? -1 : 1)), 1000);
    });
  }
  // 截图时按不了 ⌃：输入框一出现就摆出「正在听」（error 时摆出没授权的那句）
  if (listening)
    effect(() => {
      if (draft() && !talk())
        talk.set(
          listening === "error"
            ? { listening: false, error: "没有麦克风授权：系统设置 › 隐私与安全性 › 麦克风" }
            : { listening: true, levels: [0.2, 0.7, 1, 0.5, 0.3] },
        );
    });
  if (showcase) useScreens([SHOWCASE]);
  if (trace) traceDrags();
  const main = displays().find((d) => d.primary) ?? displays()[0];
  const screen = showcase
    ? SHOWCASE.frame
    : main && { x: main.bounds.origin.x, y: main.bounds.origin.y, w: main.bounds.size.width, h: main.bounds.size.height };
  const line = screen && { x: screen.x + screen.w / 2 - 300, y: screen.y + screen.h / 2 + 142, w: 420, h: 26 };
  const mock = createMockOS({
    screen,
    seed: seed !== "none",
    selection: selection && line ? { text: selection, source: "selection", lines: [{ text: selection, frame: line }] } : null,
    clipboardImage: () => (clip || pastes ? { w: 1280, h: 800 } : null),
    permissions: { ...(noAccess ? { accessibility: false } : {}), ...(permits ? JSON.parse(permits) : {}) },
    legacyRoot: !!legacy,
    windowGone: !!gone,
    syncedDocuments: !!synced,
  });
  if (folder) mock.nextFolder(folder);
  if (saveTo) mock.nextSave(saveTo);
  // 导出的替身：把收到的标注（工具、样式、颜色、粗细、实心、点）记进 Storage "mock.render"，测试据此核对导出带上了什么
  useRenderer(async (snap, sel, shapes) => {
    await Storage.setItem("mock.render", JSON.stringify(shapes.map(({ tool, kind, color, size, fill, text, n, points }) => ({ tool, kind, color, size, fill, text, n, points }))));
    return fakePng(Math.round(sel.w * snap.scale), Math.round(sel.h * snap.scale));
  });
  if (many) fill(mock, Number(many));
  install(mock);
  // 开机启动不碰真系统：现状记在 Storage，改不了时像系统那样拒绝
  // 更新源：没给 preview.update 时用真的（开发运行里它说「开发版不检查更新」，不联网）
  if (update) useUpdateSource(fakeUpdates(JSON.parse(update) as FakeUpdate));
  useLoginItem({
    get: async () => (await Storage.getItem("mock.login")) === "1",
    set: async (on) => {
      if (loginFails) throw Object.assign(Error("开发版不能开机启动"), { code: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" });
      await Storage.setItem("mock.login", on ? "1" : "0");
    },
  });
  launch(showcase ? Showcase : undefined, { global: !showcase });
  if (openPrefs) openSettings();
}
void preview();
