/**
 * [INPUT]: 依赖 os.ts 的 Project、Item、Element 类型。
 * [OUTPUT]: 提供 folderPrompt（交给 Agent 的短提示词，改 Mark 本身的批注单独列出）、isSelf、roleName、elementName、describe、
 *           placeOf（一句话说清范围在哪：应用、窗口、窗口里的方位，pt 与百分比；选中整扇窗口时说点下处）。
 * [POS]: Mark 与任意本机 Agent 的文字边界。纯函数，不依赖窗口和剪贴板，Node 也能直接跑。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import type { Element, Item, Point, Project, Rect } from "./os";

// mark://reshoot?project=<组>：Agent 改完打开它，Mark 拍改后图（见 after.ts；这里只拼链接，保持纯函数）
export const reshootLink = (path: string) => `mark://reshoot?project=${encodeURIComponent(path)}`;

// ---- 新版：项目即文件夹，交给 Agent 的只是一句话，指向 mark.md 与 shots/ ----
// 指向 Mark 自己界面的批注是改 Mark 的请求：单独列出，带组件与「文件:行」；markDir 为开发版的 Mark 源码目录
export function folderPrompt(p: Pick<Project, "path" | "items">, items: Item[] = [], markDir?: string) {
  const head =
    `读 \`${p.path}/mark.md\`，处理 ${p.items} 条。先看 \`${p.path}/shots/overview-*.png\`，编号对应条目；条目注明细节图时再打开。` +
    "先按「可搜文字」和「标识」grep 定位代码。图与文字冲突时以图为准。";
  const tail = `改完按编号回报改了哪个文件，再打开 \`${reshootLink(p.path)}\`（macOS 用 open 命令）让 Mark 拍改后图 shots/NNN-after.png，看图确认改对了。`;
  const self = items.filter(isSelf);
  if (!self.length) return head + tail;
  const others = items.filter((i) => !isSelf(i)).map((i) => i.n);
  const lines = self.map((i) => {
    const e = i.target!.chain[0]!;
    return `- 第 ${i.n} 条 · ${e.component}` + (e.source ? ` · ${e.source}` : "");
  });
  return [
    head,
    `其中 ${self.length} 条是对 Mark 本身的修改请求（改软件），` + (markDir ? `源码在 \`${markDir}\`：` : "位置如下："),
    ...lines,
    others.length ? `其余第 ${others.join("、")} 条是对其他应用界面的批注，按内容处理。` : "",
    tail,
  ]
    .filter(Boolean)
    .join("\n");
}
export const isSelf = (i: Pick<Item, "intent" | "target">) => i.intent === "change-software" && !!i.target?.chain[0]?.component;

// 系统原名（macOS AXRole / Windows ControlType）→ 界面上的叫法；不认识的去掉 AX 前缀原样显示
const ROLES: Record<string, string> = {
  AXButton: "按钮", Button: "按钮", AXStaticText: "文字", Text: "文字", AXTextField: "输入框", AXTextArea: "输入框",
  Edit: "输入框", AXGroup: "分组", Group: "分组", Pane: "面板", AXWindow: "窗口", Window: "窗口",
  AXList: "列表", List: "列表", AXRow: "行", ListItem: "列表项", AXToolbar: "工具栏", ToolBar: "工具栏",
  AXScrollArea: "滚动区", AXImage: "图片", Image: "图片", AXLink: "链接", Hyperlink: "链接",
  AXMenuBar: "菜单栏", MenuBar: "菜单栏", AXCheckBox: "复选框", CheckBox: "复选框", AXWebArea: "网页",
  Document: "文档", AXTable: "表格", Table: "表格", AXCell: "单元格", AXTabGroup: "标签组", Tab: "标签",
};
export const roleName = (role: string) => ROLES[role] ?? role.replace(/^AX/, "");
export const elementName = (e: Element) => [roleName(e.role), e.label].filter(Boolean).join(" · ");

const r = Math.round;

// ---- 位置：给 Agent 一句不会读错的话 ----
// 窗口按三等分说方位：左上部、上部正中、右侧中部……几乎盖满窗口时直说
const THIRDS = { h: ["左", "中", "右"], v: ["上", "中", "下"] } as const;
function region(x0: number, x1: number, y0: number, y1: number) {
  if (x1 - x0 >= 90 && y1 - y0 >= 90) return "几乎整个";
  const third = (a: number, b: number) => Math.min(2, Math.max(0, Math.floor((a + b) / 2 / 33.34)));
  const h = THIRDS.h[third(x0, x1)],
    v = THIRDS.v[third(y0, y1)];
  if (h === "中" && v === "中") return "正中";
  if (h === "中") return `${v}部正中`;
  if (v === "中") return `${h}侧中部`;
  return `${h}${v}部`;
}
const pct = (v: number) => Math.min(100, Math.max(0, r(v * 100)));
// 选中整扇窗口（或几乎整扇）时点下处在窗口的哪儿：方位与百分比
function pointIn(base: Rect, p: Point) {
  const x = p.x - base.x,
    y = p.y - base.y;
  const px = pct(x / base.w),
    py = pct(y / base.h);
  return { x, y, px, py, region: region(px, px, py, py) };
}
// 范围相对窗口（没有窗口就相对整块屏）：方位、pt、百分比。点只有坐标与百分比。
// 选中的是整扇窗口（带 point）时范围说明不了位置，改说点下处
export function placeOf(i: Pick<Item, "kind" | "target" | "area" | "point">): string | undefined {
  const t = i.target;
  const a: Rect | undefined = i.area ?? t?.chain[0]?.frame;
  if (!t || !a) return undefined;
  const base = t.window?.frame ?? t.display.frame;
  const where = t.window ? `${t.app ? t.app.name + " 的" : ""}${t.window.title ? `「${t.window.title}」` : ""}窗口` : "屏幕";
  const inside = t.window ? "窗口内" : "屏幕上";
  if (i.point) {
    const q = pointIn(base, i.point);
    return `${where}的${q.region}（选中的是整扇窗口，以点下处为准）：点在${inside} (${r(q.x)}, ${r(q.y)}) pt，宽 ${q.px}%，高 ${q.py}%`;
  }
  const x = a.x - base.x,
    y = a.y - base.y;
  const x0 = pct(x / base.w),
    y0 = pct(y / base.h);
  if (i.kind === "point") return `${where}的${region(x0, x0, y0, y0)}：${inside} (${r(x)}, ${r(y)}) pt，宽 ${x0}%，高 ${y0}%`;
  const x1 = pct((x + a.w) / base.w),
    y1 = pct((y + a.h) / base.h);
  return `${where}的${region(x0, x1, y0, y1)}：${inside} (${r(x)}, ${r(y)}) ${r(a.w)}×${r(a.h)} pt，宽 ${x0}%–${x1}%，高 ${y0}%–${y1}%`;
}
// 列表与输入框上方的一行：它指的是什么
export function describe(i: Pick<Item, "kind" | "target" | "area" | "text" | "point" | "targets" | "moveTo">) {
  if (i.kind === "image") return "粘贴的图片";
  if (i.kind === "text") return "“" + (i.text ?? "").replace(/\s+/g, " ") + "”";
  if (i.targets?.length) return `${i.targets.length} 个元素：` + i.targets.map((t) => (t.chain[0] ? elementName(t.chain[0]) : "")).join("、");
  if (i.moveTo && i.target?.chain[0]) return `${elementName(i.target.chain[0])} → ${i.moveTo.onto ? elementName(i.moveTo.onto) : "这里"}`;
  if (i.kind === "element" && i.target?.chain[0]) {
    const e = i.target.chain[0];
    if (!i.point) return elementName(e);
    const where = pointIn(i.target.window?.frame ?? i.target.display.frame, i.point).region;
    return `${e.role === "AXWindow" ? "整扇窗口" : elementName(e)} · 点在${where}`;
  }
  const a = i.area ?? i.target?.chain[0]?.frame;
  if (!a) return "屏幕";
  if (i.kind === "area") return `区域 ${r(a.w)}×${r(a.h)}`;
  const win = i.target?.window?.frame;
  return win ? `点 · 窗口内 (${r(a.x - win.x)}, ${r(a.y - win.y)})` : `点 · 屏幕 (${r(a.x)}, ${r(a.y)})`;
}
