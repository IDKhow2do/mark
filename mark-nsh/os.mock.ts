/**
 * [INPUT]: 依赖 os.ts 的 MarkOS 与各数据类型，NSH Storage（只写操作记录，供测试核对）。
 * [OUTPUT]: 提供 createMockOS、MockOS、MockOptions、demoScreen：内存里的假屏幕（一个嵌套的示例窗口、
 *           菜单栏和角落的通知按钮）、假项目文件夹、假剪贴板图片与假的冻结截图暂存。写批注、截图、冻结与切图、粘贴、删图（deleteShot，还有批注引用时报错）、打开文件夹、
 *           拿键盘、开始与停止听写、拍改后图、换根目录、搬组、选文件夹、更新前核对签名（恒为同一个签名）、截图的取屏（主屏，不写文件）、写图、复制与另存为（nextSave 设好「用户」选的路径）记入 Storage "mock.journal"。换根目录后只列新根目录下的组；选文件夹给 nextFolder 设好的路径，
 *           iCloud 云盘（与 MockOptions.syncedDocuments 时的桌面、文稿）下的路径算云盘。拍改后图时示例窗口在就拍到，MockOptions.windowGone 时找不回。按住说话的键由测试按下（pressPushKey，可指明按的是 ⌃ 还是 fn，只有界面问的正是那个键才算按着），授权可只给几项（其余算开着），听到的话由 MockOptions.speech 给。
 * [POS]: MarkOS 的测试与预览替身。界面开发、nsh test 和截图都跑在它上面；真实实现在 os/ crate。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { Storage } from "nsh";
import type { Element, Heard, Item, MarkOS, Moved, Permissions, Point, Project, PushKey, Rect, Shot, TalkKey, Target, TextRead } from "./os";
import type { Later } from "./system";

// 假屏幕上的一个元素：children 从外到内
type Node = Element & { children?: Node[] };
export type MockOptions = {
  screen?: Rect; // 主屏（逻辑点），默认 1920×1080
  seed?: boolean; // 预置两个示例项目
  permissions?: Partial<Permissions>;
  selection?: TextRead | null; // 前台应用当前选中的文字
  clipboardImage?: () => { w: number; h: number } | null; // 剪贴板里的图片（像素尺寸）；没有为 null
  pages?: string[]; // 第 i 次确认时示例窗口显示的页面（默认都是 "a"）；底图记下当时的页面，同页才算画面对得上
  // 按住说话：听到的话（每读一次多出一个字，停下时给全）；error 时开始听即失败（如没授权）
  speech?: { words: string } | { error: string };
  legacyRoot?: boolean; // 项目还在旧版的默认根目录 ~/Documents/Mark：启动时搬到 ~/Mark
  windowGone?: boolean; // 拍改后图时示例窗口已经关了（找不回）
  syncedDocuments?: boolean; // 开着 iCloud「桌面与文稿」同步：~/Documents、~/Desktop 下算云盘
};
// 截图的暂存目录（替身不写文件，只记路径）
export const MOCK_SNIP = "/tmp/mark-mock/snip";
// 读 PNG 头里的宽高（替身里写图的只有截图导出的替身，给的是带头的几个字节）
function pngSize(b: Uint8Array): { w: number; h: number } {
  const at = (i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
  return b.length >= 24 ? { w: at(16), h: at(20) } : { w: 0, h: 0 };
}
export type MockOS = MarkOS &
  Later & {
    screen: Rect;
    movePointer(p: Point): void;
    frozen(): number[];
    pressPushKey(key: PushKey, which?: TalkKey): void;
    listening(): boolean;
    nextFolder(path: string | null): void; // 下一次选文件夹时「用户」选的（null 为取消）
    nextSave(path: string | null): void; // 下一次另存为时「用户」选的（null 为取消）
  };

const box = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const inside = (r: Rect, p: Point) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h;
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// ---- 假屏幕：示例窗口以屏幕中心为准，屏幕正中是「立即购买」按钮 ----
export function demoScreen(screen: Rect) {
  const cx = screen.x + screen.w / 2,
    cy = screen.y + screen.h / 2;
  const win = box(cx - 540, cy - 340, 1080, 640);
  const text = (label: string, r: Rect): Node => ({ role: "AXStaticText", label, value: label, frame: r });
  const row = (label: string, i: number): Node => ({
    role: "AXRow",
    label,
    frame: box(win.x + 12, win.y + 72 + i * 40, 196, 34),
    children: [text(label, box(win.x + 28, win.y + 80 + i * 40, 120, 18))],
  });
  const card: Node = {
    role: "AXGroup",
    label: "定价卡片",
    frame: box(cx - 160, cy - 110, 320, 170),
    children: [
      text("专业版", box(cx - 136, cy - 92, 120, 24)),
      text("¥ 68 / 月", box(cx - 136, cy - 60, 140, 22)),
      { role: "AXButton", label: "立即购买", identifier: "buyButton", frame: box(cx - 60, cy - 16, 120, 32) },
    ],
  };
  const content: Node = {
    role: "AXScrollArea",
    label: "画布",
    frame: box(win.x + 220, win.y + 52, win.w - 220, win.h - 52),
    children: [
      card,
      text("好的工具会退到背景里，把注意力留给手上的事。", box(cx - 300, cy + 110, 600, 26)),
      text("只有在你需要的时候，它才会出现。", box(cx - 300, cy + 142, 420, 26)),
    ],
  };
  const window: Node = {
    role: "AXWindow",
    label: "示例 — 定价页",
    frame: win,
    children: [
      {
        role: "AXToolbar",
        label: "工具栏",
        frame: box(win.x, win.y, win.w, 52),
        children: [
          { role: "AXButton", label: "返回", frame: box(win.x + 84, win.y + 12, 28, 28) },
          { role: "AXButton", label: "分享", frame: box(win.x + win.w - 132, win.y + 12, 52, 28) },
          { role: "AXButton", label: "导出", identifier: "exportButton", frame: box(win.x + win.w - 72, win.y + 12, 56, 28) },
        ],
      },
      { role: "AXList", label: "页面", frame: box(win.x, win.y + 52, 220, win.h - 52), children: ["首页", "价格", "博客"].map(row) },
      content,
    ],
  };
  const menubar: Node = { role: "AXMenuBar", label: "菜单栏", frame: box(screen.x, screen.y, screen.w, 24) };
  const corner: Node = {
    role: "AXButton",
    label: "通知中心",
    frame: box(screen.x + screen.w - 76, screen.y + screen.h - 56, 64, 44),
  };
  return { window, menubar, corner };
}

// 自内向外的链：chain[0] 最深
function chainAt(node: Node, p: Point): Element[] {
  if (!inside(node.frame, p)) return [];
  for (const child of node.children ?? []) {
    const deeper = chainAt(child, p);
    if (deeper.length) return [...deeper, strip(node)];
  }
  return [strip(node)];
}
const strip = ({ children: _, ...e }: Node): Element => e;
function texts(node: Node): Node[] {
  return [...(node.role === "AXStaticText" ? [node] : []), ...(node.children ?? []).flatMap(texts)];
}

const SAMPLE_APP = { name: "示例", pid: 512, bundle: "dev.mark.sample" };

export function createMockOS(options: MockOptions = {}): MockOS {
  const screen = options.screen ?? box(0, 0, 1920, 1080);
  const scene = demoScreen(screen);
  const display = { id: "mock-1", frame: screen, scale: 2 };
  let pointer: Point = { x: screen.x + screen.w / 2, y: screen.y + screen.h / 2 };
  // 冻结的整屏：只记编号，切图时按范围算出像素尺寸
  const held = new Set<number>();
  const bases = new Map<string, string>(); // 写下过的窗口底图 → 当时的页面
  let kept = 0; // 第几次确认写图
  let nextFrozen = 1;
  let key: PushKey = { held: false, alone: false };
  let keyIs: TalkKey = "control";
  let heardChars: number | null = null; // 在听时已经「说」到第几个字；没在听为 null
  const LEGACY = "/Users/mark/Documents/Mark";
  let root = options.legacyRoot ? LEGACY : "/Users/mark/Mark";
  let chosen = false; // 用户选过根目录：启动时的搬家不再动它
  let picked: string | null = null;
  let saveTo: string | null = null;
  let snaps = 0;
  let tick = Date.parse("2026-12-14T09:00:00Z");
  const now = () => new Date((tick += 60_000)).toISOString();
  type Folder = { name: string; items: Item[]; next: number; updatedAt: string };
  const folders = new Map<string, Folder>();
  const journal: unknown[] = [];
  // 只写不读：测试经 app.storage() 核对「打开文件夹」等看不见的动作
  const note = (op: string, args: unknown) => {
    journal.push({ op, args });
    void Storage.setItem("mock.journal", JSON.stringify(journal));
  };
  const folder = (path: string) => {
    const f = folders.get(path);
    if (!f) throw Error("项目文件夹不存在：" + path);
    return f;
  };
  const info = (path: string, f: Folder): Project => ({ name: f.name, path, items: f.items.length, updatedAt: f.updatedAt });
  const unique = (name: string) => {
    const base = name.replace(/[\\/:*?"<>|]/g, "-").trim() || "未命名";
    let n = 1,
      candidate = base;
    while (folders.has(`${root}/${candidate}`)) candidate = `${base} ${++n}`;
    return candidate;
  };

  const spoken = () => (options.speech && "words" in options.speech ? options.speech.words : "");
  const os: MockOS = {
    screen,
    movePointer: (p) => (pointer = p),
    pressPushKey: (k, which = "control") => ((key = k), (keyIs = which)),
    listening: () => heardChars !== null,
    pushKey: (asked = "control") => (asked === keyIs ? key : { held: false, alone: false }),
    listen(langs) {
      if (options.speech && "error" in options.speech) throw Error(options.speech.error);
      heardChars = 0;
      note("listen", langs);
      return langs[0]!;
    },
    heard(): Heard {
      if (heardChars === null) return { text: "", level: 0, done: false, lang: "" };
      heardChars = Math.min(heardChars + 1, spoken().length);
      return { text: spoken().slice(0, heardChars), level: 0.6, done: false, lang: "zh-CN" };
    },
    stopListening(): Heard {
      const was = heardChars;
      heardChars = null;
      note("stopListening", null);
      return { text: was === null ? "" : spoken(), level: 0, done: true, lang: "zh-CN" };
    },
    permissions: () => ({ accessibility: true, screen: true, microphone: true, speech: true, ...options.permissions }),
    openPermissionSettings: (kind) => note("openPermissionSettings", kind),
    pointer: () => pointer,
    hitTest(p): Target {
      const chain = [scene.corner, scene.window, scene.menubar].map((n) => chainAt(n, p)).find((c) => c.length) ?? [];
      const inWindow = inside(scene.window.frame, p);
      return {
        app: inWindow ? SAMPLE_APP : chain.length ? { name: "系统", pid: 1, bundle: "dev.mark.system" } : undefined,
        window: inWindow ? { title: scene.window.label, frame: scene.window.frame } : undefined,
        display,
        chain,
      };
    },
    selectedText: () => options.selection ?? null,
    capture(rect, dest, opts): Shot {
      note("capture", opts?.includeSelf ? { rect, dest, includeSelf: true } : { rect, dest });
      return { path: dest, pixels: { w: Math.round(rect.w * display.scale), h: Math.round(rect.h * display.scale) } };
    },
    clipboardImage(dest): Shot | null {
      const image = options.clipboardImage?.() ?? null;
      if (!image) return null;
      note("clipboardImage", dest);
      return { path: dest, pixels: image };
    },
    readText(rect): TextRead {
      const lines = texts(scene.window)
        .filter((t) => overlaps(t.frame, rect))
        .sort((a, b) => a.frame.y - b.frame.y)
        .map((t) => ({ text: t.value ?? "", frame: t.frame }));
      return { text: lines.map((l) => l.text).join("\n"), source: "ocr", lines };
    },
    root: () => root,
    setRoot(path) {
      if (!path.startsWith("/")) throw Error("根目录要用绝对路径：" + path);
      root = path;
      chosen = true;
      note("setRoot", path);
    },
    // 换根目录时搬组：同名的留在原处；两个根目录互相包含时拒绝（与系统层一致）
    moveProjects(from, to): Moved {
      const inside = (a: string, b: string) => a === b || a.startsWith(b + "/");
      if (from !== to && (inside(to, from) || inside(from, to))) throw Error("新位置与原来的批注文件夹互相包含，搬不了；换个位置，或只换位置不搬");
      const out: Moved = { moved: [], left: [] };
      for (const [path, f] of [...folders].filter(([p]) => p.startsWith(from + "/")).sort((a, b) => a[1].name.localeCompare(b[1].name))) {
        const next = `${to}/${f.name}`;
        if (folders.has(next)) {
          out.left.push({ name: f.name, why: "新位置已有同名的组" });
          continue;
        }
        folders.delete(path);
        folders.set(next, f);
        out.moved.push(f.name);
      }
      note("moveProjects", { from, to, ...out });
      return out;
    },
    cloudPlace(path) {
      if (path.startsWith("/Users/mark/Library/Mobile Documents/")) return "iCloud 云盘";
      if (options.syncedDocuments && /^\/Users\/mark\/(Documents|Desktop)(\/|$)/.test(path)) return `iCloud 同步的「${path.includes("/Documents") ? "文稿" : "桌面"}」`;
      return null;
    },
    nextFolder: (path) => (picked = path),
    nextSave: (path) => (saveTo = path),
    snipDir: () => MOCK_SNIP,
    // 截图：截下主屏（替身只有一块屏），图不写文件
    snapScreen(at, dir) {
      snaps += 1;
      note("snapScreen", { at, dir });
      return {
        frame: screen,
        scale: display.scale,
        image: `${dir}/screen-${snaps}.png`,
        blur: `${dir}/screen-${snaps}-blur.png`,
        blurScale: display.scale / 14,
      };
    },
    writePng(bytes, dest): Shot {
      const absolute = /^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])/i.test(dest);
      if (!absolute || !/\.png$/i.test(dest)) throw Error("图片要存到绝对路径的 .png：" + dest);
      const pixels = pngSize(bytes);
      note("writePng", { dest, pixels });
      return { path: dest, pixels };
    },
    copyPng: (path) => note("copyPng", path),
    saveAs(name) {
      note("saveAs", name);
      return saveTo;
    },
    overlayBeat: () => false,
    blockMainForTest: () => false,
    chooseFolder(start) {
      note("chooseFolder", start ?? null);
      return picked;
    },
    // 搬家：把旧根目录下的项目整体换到 ~/Mark；用户选过根目录就不搬
    migrateRoot() {
      if (chosen || root !== LEGACY) return null;
      const to = "/Users/mark/Mark";
      for (const [path, f] of [...folders]) {
        folders.delete(path);
        folders.set(to + path.slice(LEGACY.length), f);
      }
      root = to;
      note("migrateRoot", { from: LEGACY, to });
      return { from: LEGACY, to };
    },
    // 只列当前根目录下的组
    projects: () =>
      [...folders.entries()]
        .filter(([path]) => path.startsWith(root + "/") && !path.slice(root.length + 1).includes("/"))
        .map(([path, f]) => info(path, f))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    createProject(name) {
      const unique_ = unique(name);
      const path = `${root}/${unique_}`;
      const f = { name: unique_, items: [], next: 1, updatedAt: now() };
      folders.set(path, f);
      note("createProject", unique_);
      return info(path, f);
    },
    renameProject(path, name) {
      const f = folder(path);
      const next = name.trim() === f.name ? path : `${root}/${unique(name)}`;
      folders.delete(path);
      f.name = next.slice(root.length + 1);
      f.updatedAt = now();
      folders.set(next, f);
      return info(next, f);
    },
    items: (path) => folder(path).items.map((i) => ({ ...i })),
    saveItem(path, item) {
      const f = folder(path);
      if (!item.target && item.kind !== "image") throw Error("只有粘贴的图片可以不指向屏幕上的东西");
      const n = item.n ?? f.next++;
      const saved: Item = { ...item, n };
      const at = f.items.findIndex((i) => i.n === n);
      if (at >= 0) f.items[at] = saved;
      else f.items.push(saved);
      f.updatedAt = now();
      note("saveItem", saved);
      return { ...saved };
    },
    deleteShot(path, shot) {
      const f = folder(path);
      const user = f.items.find((i) => i.shots.includes(shot));
      if (user) throw Error(`第 ${user.n} 条还在用这张图：${shot}`);
      note("deleteShot", { path, shot });
    },
    deleteItem(path, n) {
      const f = folder(path);
      const k = f.items.find((i) => i.n === n)?.overview?.k;
      f.items = f.items.filter((i) => i.n !== n);
      f.updatedAt = now();
      note("deleteItem", { path, n });
      // 与系统层一致：这扇窗口没有别的批注了，底图与概览一起删
      if (k && !f.items.some((i) => i.overview?.k === k)) bases.delete(`${path}/shots/window-${k}.png`);
    },
    reveal: (path) => note("reveal", path),
    sourceDir: () => "/Users/mark/src/stem/mark-nsh",
    ownPid: () => 4321,
    takeKeyboard(frame) {
      note("takeKeyboard", frame);
      return true;
    },
    freeze(at, opts) {
      const id = nextFrozen++;
      held.add(id);
      note("freeze", opts?.includeSelf ? { id, at, includeSelf: true } : { id, at });
      return id;
    },
    keepFrozen(id, spec) {
      if (!held.delete(id)) throw Error("选中时的截图已经释放");
      note("keepFrozen", { id, ...spec });
      const px = (r: Rect, scale: number, max: number) => {
        const k = Math.min(scale, max / Math.max(r.w, r.h));
        return { w: Math.round(r.w * k), h: Math.round(r.h * k) };
      };
      // 底图：bases 里同一页面的沿用；都不是就写下 baseDest，记下这次的页面
      const page = options.pages?.[kept++] ?? options.pages?.at(-1) ?? "a";
      const hit = spec.bases.findIndex((b) => bases.get(b.path) === page);
      const scene = hit >= 0 ? "same" : spec.baseDest ? "new" : "none";
      if (scene === "new") bases.set(spec.baseDest!, page);
      const shots: Shot[] = [];
      if (spec.contextDest && (spec.bases[hit]?.crowded || scene === "none"))
        shots.push({ path: spec.contextDest, pixels: px(spec.context, 1, 1568) });
      if (spec.cropDest) shots.push({ path: spec.cropDest, pixels: px(spec.crop, display.scale, 1024) });
      return hit >= 0 ? { shots, scene, base: hit } : { shots, scene };
    },
    // 拍改后图：示例窗口还开着（没挪过）就按改前图的范围出图，像素按 2×；关了为 null
    reshoot(spec) {
      note("reshoot", spec);
      if (options.windowGone || spec.bundle !== SAMPLE_APP.bundle || spec.title !== scene.window.label) return null;
      return { path: spec.dest, pixels: { w: Math.round(spec.area.w * 2), h: Math.round(spec.area.h * 2) } };
    },
    renderOverview(spec) {
      note("renderOverview", spec);
      const k = Math.min(1, 1568 / Math.max(spec.covered.w, spec.covered.h));
      return { path: spec.dest, pixels: { w: Math.round(spec.covered.w * k), h: Math.round(spec.covered.h * k) } };
    },
    dropFrozen(id) {
      if (held.delete(id)) note("dropFrozen", id);
    },
    frozen: () => [...held],
    // 屏上文字的排布：假屏幕里与 rect 相交的文字，逐字分界按行宽均分
    textLayout(rect): TextRead {
      note("textLayout", rect);
      const lines = texts(scene.window)
        .filter((t) => overlaps(t.frame, rect) && t.value)
        .sort((a, b) => a.frame.y - b.frame.y || a.frame.x - b.frame.x)
        .map((t) => {
          const text = t.value!;
          const cuts = Array.from({ length: text.length + 1 }, (_, i) => t.frame.x + (t.frame.w * i) / text.length);
          return { text, frame: t.frame, cuts };
        });
      return { text: lines.map((l) => l.text).join("\n"), source: "ocr", lines };
    },
    // 更新前核对签名：替身里装的都是同一个签名（签名不同的情形由更新源替身给，见 Preview 的 preview.update）
    updateSigner(appId) {
      note("updateSigner", appId);
      return null;
    },
    elementsIn(rect) {
      const covers = (e: Element) =>
        e.frame.x >= rect.x && e.frame.y >= rect.y && e.frame.x + e.frame.w <= rect.x + rect.w && e.frame.y + e.frame.h <= rect.y + rect.h;
      const found: Element[] = [];
      const walk = (n: Node) => {
        if (found.length >= 20 || !overlaps(n.frame, rect)) return;
        if (covers(n) && n.label) return void found.push(strip(n));
        (n.children ?? []).forEach(walk);
      };
      walk(scene.window);
      return found;
    },
  };
  if (options.seed) seed(os);
  return os;
}

const AT = "2026-12-14T09:00:00.000Z";
// 预置的两个项目：一个三条，一个一条。用于预览、截图和文件夹测试
function seed(os: MockOS) {
  const hit = (p: Point) => os.hitTest(p);
  const c = { x: os.screen.x + os.screen.w / 2, y: os.screen.y + os.screen.h / 2 };
  const site = os.createProject("官网改版");
  const buy = hit(c);
  os.saveItem(site.path, { kind: "element", say: "按钮文案改成「开始试用」", target: buy, shots: ["shots/001-crop.png"], at: AT });
  const area = { x: c.x - 160, y: c.y - 110, w: 320, h: 170 };
  os.saveItem(site.path, { kind: "area", say: "卡片四周留白再大一点", target: hit(c), area, shots: ["shots/002-crop.png"], at: AT });
  const line = { x: c.x - 300, y: c.y + 142, w: 420, h: 26 };
  os.saveItem(site.path, {
    kind: "text",
    say: "删掉这句",
    target: hit({ x: line.x + 10, y: line.y + 10 }),
    area: line,
    text: "只有在你需要的时候，它才会出现。",
    shots: [],
    at: AT,
  });
  const settings = os.createProject("设置页");
  os.saveItem(settings.path, {
    kind: "point",
    say: "这里加一个帮助入口",
    target: hit({ x: c.x + 400, y: c.y - 300 }),
    area: { x: c.x + 400, y: c.y - 300, w: 1, h: 1 },
    shots: [],
    at: AT,
  });
}
