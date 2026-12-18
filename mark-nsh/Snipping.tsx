/**
 * [INPUT]: 依赖 snip 的截图状态与动作（工具、各工具的样式、最近颜色、二级菜单、自选颜色的取色器）、ColorPicker 的取色器、ink 的 drawShapes 与 hexOf、KINDS 与 badgeText、prefs 的 keyLabel（提示里写现在的工具键与批注键）、
 *           design 的颜色、INK、状态与组件（ToolButton、Icon、Separator、Tip、paper、enter、springy、glide、STATE）、geometry 的 clamp / toLocal，
 *           system 的 takeKeyboard，NSH 的 Canvas、Image、Input、Text、View、effect、untracked、createMotion 与 nsh/desktop 的 Window。
 * [OUTPUT]: 提供 SnipWindow（截图层：盖住指针所在那块屏的一扇窗）、SnipLayer（单屏内容，预览直接铺用）、BAR（工具条的大小）、barAt（工具条放哪）。
 * [POS]: 截图的界面。画冻结的那一屏、选区外压暗、选区边框与八个把手、像素尺寸、标注（与导出同一个 drawShapes）、文字输入、工具条、二级菜单与按钮提示；
 *        工具条分三区（画：六个工具各带 ⌄ | 改：橡皮擦、撤销、重做 | 出：放弃、钉住、另存为、存进当前组、批注、复制；批注与复制是淡朱红底，一眼看得见），按钮位置在这里算好（layout），提示与菜单按它对齐；
 *        工具条下方一行批注（NoteRow，与拾取输入框同一套墨线光标）：写一句回车记成一条，不写回车复制；不自己拿焦点（工具键不带修饰键），点回画面放掉焦点；
 *        文字输入框跟着字变宽、⇧回车换行变高，宽到屏边才折行；改写好的那段字时它在画布上先藏起来；选区外的光标是往那边拉大的箭头；
 *        样式、颜色与粗细在各工具的二级菜单里（Mark 自绘，从工具条那一侧浮出），条上只在拿着的工具右下角露当前颜色；
 *        判断都交给 snip.ts。还没选时悬停吸附的窗口或控件描一圈并露出尺寸（换目标时框、压暗与尺寸签按 spring-hover 滑过去），底部一句怎么用。
 *        截图层与拾取层一样是不激活应用的面板：focus 后请系统层把它定为键盘窗口（打字、Esc、⌘C），前台仍是原应用。
 *        冻结的画面还在路上时（系统层写原图要一会儿）底下是活的屏幕，压暗照样盖着，看起来一样。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { imageURL } from "./imagePath";
import { Canvas, platform, computed, createMotion, effect, Image, signal, Text, untracked, View, type InputRef, type JSX, type Motion } from "nsh";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { C, enter, F, glide, Icon, INK, inkCaret, M, paper, R, Separator, SP, springy, STATE, T, Tip, ToolButton, Z, type Glyph } from "./design";
import { clamp, toLocal, type Screen } from "./geometry";
import { ColorPicker, PICKER_H } from "./ColorPicker";
import { badgeText, drawShapes, hexOf, KINDS, textExtent, type Kind, type Shape, type Size, type Tool } from "./ink";
import { keyLabel } from "./prefs";
import type { Point, Rect } from "./os";
import {
  busy,
  canRedo,
  canUndo,
  closeSnip,
  commitText,
  dragging,
  drawing,
  finish,
  growHandle,
  handleAt,
  handlesOf,
  hoverRect,
  keyTick,
  menu,
  note,
  picker,
  pickTool,
  pinNow,
  recent,
  pixelSize,
  redoInk,
  sel,
  session,
  setStyle,
  shapes,
  snipDown,
  snipDrag,
  snipHover,
  snipUp,
  styles,
  toggleMenu,
  togglePicker,
  tool,
  typing,
  undoInk,
  type Handle,
  type Pick,
} from "./snip";
import { osAsync } from "./system";

// ============================================================================
//  工具条：三区，中间一道发丝线隔开。画（六个工具，每个旁边一个 ⌄ 开二级菜单）| 改（橡皮擦、撤销、重做）| 出（放弃、钉住、另存为、存进当前组、复制）。
//  样式、颜色与粗细都在各工具的二级菜单里；条上只在拿着的工具右下角露一个当前颜色的小点。
//  各按钮的位置在这里算好（绝对定位），提示与二级菜单按同一套位置对齐
// ============================================================================
const TOOLS: { id: Tool; label: string }[] = [
  { id: "shape", label: "形状" },
  { id: "arrow", label: "箭头" },
  { id: "pen", label: "画笔" },
  { id: "text", label: "文字" },
  { id: "number", label: "编号" },
  { id: "mosaic", label: "打码" },
];
// 每种样式的名字与条上的图标（图标随样式换：拿着椭圆就是圆）
const KIND: Record<Kind, { label: string; glyph: Glyph }> = {
  rect: { label: "矩形", glyph: "square" },
  round: { label: "圆角矩形", glyph: "squircle" },
  ellipse: { label: "椭圆", glyph: "circle" },
  line: { label: "直线", glyph: "slash" },
  single: { label: "箭头", glyph: "arrow" },
  curve: { label: "手写箭头 · 跟着手走", glyph: "arrow" },
  taper: { label: "渐粗箭头", glyph: "arrow" },
  pen: { label: "画笔", glyph: "penLine" },
  marker: { label: "荧光笔", glyph: "marker" },
  plain: { label: "文字", glyph: "text" },
  label: { label: "带底文字", glyph: "text" },
  solid: { label: "实心编号", glyph: "numbered" },
  ring: { label: "空心编号", glyph: "numbered" },
  letter: { label: "字母编号", glyph: "numbered" },
  mosaic: { label: "马赛克", glyph: "mosaic" },
  blur: { label: "模糊", glyph: "droplet" },
};
const BUTTON = 28; // 面板里的方钮（ToolButton 默认大小）
const MORE = 14; // 工具旁的 ⌄
const SEP = { h: 18, gap: SP.s8 }; // 分区的发丝线：高、两边留白
const ROW = BUTTON + 2 * SP.s4; // 工具那一行的高
const NOTE = { h: 30, line: 20 }; // 下方批注那一行：框高、字的行高
type Slot = { id: string; x: number; w: number };
// 按钮从左到右的位置（相对工具条内沿）
function layout(): { slots: Slot[]; w: number } {
  const slots: Slot[] = [];
  let x = SP.s4;
  const put = (id: string, w: number, after: number) => {
    slots.push({ id, x, w });
    x += w + after;
  };
  TOOLS.forEach((t, i) => {
    put(t.id, BUTTON, 0);
    put(t.id + "-more", MORE, i === TOOLS.length - 1 ? 0 : SP.s4);
  });
  x += SEP.gap;
  put("sep-1", 1, SEP.gap);
  for (const id of ["eraser", "undo", "redo"]) put(id, BUTTON, id === "redo" ? 0 : SP.s2);
  x += SEP.gap;
  put("sep-2", 1, SEP.gap);
  for (const id of ["cancel", "pin", "saveAs", "save", "mark", "copy"]) put(id, BUTTON, id === "copy" ? 0 : SP.s2);
  return { slots, w: x + SP.s4 };
}
const LAYOUT = layout();
const slotOf = (id: string) => LAYOUT.slots.find((k) => k.id === id)!;
export const BAR = { w: LAYOUT.w + 2, h: ROW + NOTE.h + SP.s4 + 2 };
const GAP = SP.s8; // 工具条、尺寸签与选区之间
const CHIP = { h: 22 };

// 工具条放哪：选区下方（右对齐），放不下就上方，再放不下就在选区里的右下角；都夹进可见区
export function barAt(r: Rect, visible: Rect): Point {
  const x = clamp(r.x + r.w - BAR.w, visible.x + GAP, visible.x + visible.w - BAR.w - GAP);
  if (r.y + r.h + GAP + BAR.h <= visible.y + visible.h) return { x, y: r.y + r.h + GAP };
  if (r.y - GAP - BAR.h >= visible.y) return { x, y: r.y - GAP - BAR.h };
  return { x, y: r.y + r.h - GAP - BAR.h };
}
const CURSOR: Record<Handle, "nwse-resize" | "nesw-resize" | "ns-resize" | "ew-resize"> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};

// 选区外压暗：四块围住选区（没有选区也没有吸附时整屏压暗）
function Dim(p: { hole: Rect | null; w: number; h: number }) {
  const dim = { position: "absolute" as const, backgroundColor: INK.dim, pointerEvents: "none" as const };
  const r = p.hole;
  if (!r) return <View testID="snip-dim" style={{ ...dim, left: 0, top: 0, width: p.w, height: p.h }} />;
  return (
    <>
      <View testID="snip-dim-top" style={{ ...dim, left: 0, top: 0, width: p.w, height: Math.max(0, r.y) }} />
      <View testID="snip-dim-bottom" style={{ ...dim, left: 0, top: r.y + r.h, width: p.w, height: Math.max(0, p.h - r.y - r.h) }} />
      <View testID="snip-dim-left" style={{ ...dim, left: 0, top: r.y, width: Math.max(0, r.x), height: r.h }} />
      <View style={{ ...dim, left: r.x + r.w, top: r.y, width: Math.max(0, p.w - r.x - r.w), height: r.h }} />
    </>
  );
}

// ---- 还没选时悬停吸附的框：换目标时框、压暗与尺寸签按 spring-hover 滑过去（同拾取的高亮），刚出现时直接到位 ----
// 框是 box 的 translateX/Y（左上角）与 scaleX/Y（宽高），本屏坐标；压暗的四块由它算出，边线粗细不随大小变
type Hovered = { box: Motion; chip: Motion; shown: Rect | null };
function hoverTo(g: Hovered, r: Rect | null, chip: Point) {
  const jump = !g.shown;
  g.shown = r;
  if (!r) return;
  glide(g.box, { translateX: r.x, translateY: r.y, scaleX: Math.max(r.w, 1), scaleY: Math.max(r.h, 1) }, jump);
  glide(g.chip, { translateX: chip.x, translateY: chip.y }, jump);
}
const HOVER_EDGE = 2;
function HoverGlide(p: { g: Hovered; w: number; h: number; label: string; size: string }) {
  const { translateX: x, translateY: y, scaleX: w, scaleY: h } = p.g.box;
  const at = { position: "absolute" as const, left: 0, top: 0, width: 1, height: 1, transformOrigin: "top left", pointerEvents: "none" as const };
  const dim = { ...at, backgroundColor: INK.dim };
  const edge = { ...at, backgroundColor: C.mark };
  return (
    <>
      <View style={{ ...dim, width: p.w, transform: [{ scaleY: y }] }} />
      <View style={{ ...dim, width: p.w, transform: [{ translateY: y.add(h) }, { scaleY: y.add(h).mul(-1).add(p.h) }] }} />
      <View style={{ ...dim, transform: [{ translateY: y }, { scaleX: x }, { scaleY: h }] }} />
      <View style={{ ...dim, transform: [{ translateX: x.add(w) }, { translateY: y }, { scaleX: x.add(w).mul(-1).add(p.w) }, { scaleY: h }] }} />
      <View testID="snip-hover" accessibilityLabel={p.label} style={{ ...edge, height: HOVER_EDGE, transform: [{ translateX: x }, { translateY: y }, { scaleX: w }] }} />
      <View style={{ ...edge, height: HOVER_EDGE, transform: [{ translateX: x }, { translateY: y.add(h).add(-HOVER_EDGE) }, { scaleX: w }] }} />
      <View style={{ ...edge, width: HOVER_EDGE, transform: [{ translateX: x }, { translateY: y }, { scaleY: h }] }} />
      <View style={{ ...edge, width: HOVER_EDGE, transform: [{ translateX: x.add(w).add(-HOVER_EDGE) }, { translateY: y }, { scaleY: h }] }} />
      <View style={{ position: "absolute", left: 0, top: 0, pointerEvents: "none", transform: [{ translateX: p.g.chip.translateX }, { translateY: p.g.chip.translateY }] }}>
        <Chip id="snip-size" text={p.size} at={{ x: 0, y: 0 }} />
      </View>
    </>
  );
}

// 选区：朱红细边与八个把手（只是画；落在哪个把手由 snip.handleAt 判断）
function Selection(p: { r: Rect; live: boolean }) {
  const k = INK.handle;
  return (
    <>
      <View
        testID="snip-sel"
        style={{ position: "absolute", left: p.r.x, top: p.r.y, width: p.r.w, height: p.r.h, borderWidth: 1.5, borderColor: C.mark, pointerEvents: "none" }}
      />
      {p.live
        ? null
        : handlesOf(p.r).map((h) => (
            <View
              style={{
                position: "absolute",
                left: h.p.x - k / 2,
                top: h.p.y - k / 2,
                width: k,
                height: k,
                borderRadius: R.dot,
                borderWidth: 1.5,
                borderColor: C.mark,
                backgroundColor: C.inverse,
                pointerEvents: "none",
              }}
            />
          ))}
    </>
  );
}

function Chip(p: { at: Point; text: string; id: string }) {
  return (
    <View
      testID={p.id}
      style={{ ...paper(R.xs + 2), position: "absolute", left: p.at.x, top: p.at.y, height: CHIP.h, paddingHorizontal: SP.s8, justifyContent: "center", pointerEvents: "none" }}
    >
      <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.ink, numberOfLines: 1, fontVariant: ["tabular-nums"] }}>{p.text}</Text>
    </View>
  );
}

// ---- 工具条上的按钮提示：停 tip 这么久才出，写名字与现在的快捷键（设置里改了就跟着换） ----
type TipText = { id: string; label: string; keys?: string };
const tipOn = signal<TipText | null>(null);
let tipTimer: number | undefined;
const hint = (text: () => TipText) => (inside: boolean) => {
  clearTimeout(tipTimer);
  if (inside) tipTimer = setTimeout(() => tipOn.set(text()), M.tip);
  else if (tipOn()?.id === text().id) tipOn.set(null);
};
const keysOf = (k: Parameters<typeof keyLabel>[0]) => keyLabel(k) || undefined;

// 工具：图标随样式换；拿着时右下角一个当前颜色的小点
function ToolSlot(p: { t: Tool; label: string }) {
  const st = () => styles()[p.t];
  const on = () => tool() === p.t;
  const tip = () => ({ id: p.t, label: KIND[st().kind].label === p.label ? p.label : `${p.label} · ${KIND[st().kind].label}`, keys: keysOf(p.t) });
  return (
    <ToolButton id={"snip-" + p.t} name={KIND[st().kind].glyph} label={p.label} on={on()} action={() => pickTool(p.t)} onHover={hint(tip)}>
      {on() && p.t !== "mosaic" ? (
        <View
          testID={`snip-${p.t}-dot`}
          accessibilityLabel={st().color}
          style={{
            position: "absolute",
            right: SP.s2 + 1,
            bottom: SP.s2 + 1,
            width: Z.dot,
            height: Z.dot,
            borderRadius: R.pill,
            backgroundColor: st().color,
            borderWidth: 1,
            borderColor: st().color === C.inverse ? C.lineStrong : C.paper,
            pointerEvents: "none",
          }}
        />
      ) : null}
    </ToolButton>
  );
}
// 工具旁的 ⌄：开这个工具的二级菜单
function MoreSlot(p: { t: Tool; label: string }) {
  const on = () => menu() === p.t;
  return (
    <View
      testID={`snip-${p.t}-more`}
      role="button"
      accessibilityLabel={`${p.label}的样式`}
      accessibilityState={{ expanded: on() }}
      onPress={() => {
        tipOn.set(null);
        toggleMenu(p.t);
      }}
      onMouseEnter={() => hint(() => ({ id: p.t + "-more", label: `${p.label}的样式、颜色与粗细` }))(true)}
      onMouseLeave={() => hint(() => ({ id: p.t + "-more", label: "" }))(false)}
      style={{
        ...springy("snappy"),
        width: MORE,
        height: BUTTON,
        borderRadius: R.button - 2,
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        backgroundColor: on() ? STATE.on.surface : STATE.rest.surface,
      }}
      hoverStyle={{ backgroundColor: on() ? STATE.on.surface : STATE.hover.surface }}
      activeStyle={{ backgroundColor: STATE.pressed.surface }}
    >
      <Icon name="chevronDown" size={Z.iconSm - 4} color={on() ? STATE.on.ink : C.meta} />
    </View>
  );
}

// 出：批注挨着复制，淡朱红底，一眼看得见；复制是终点（朱红实底）
const OUT: { id: string; glyph: Glyph; label: string; keys?: () => string | undefined; run: () => void; on?: boolean; strong?: boolean }[] = [
  { id: "cancel", glyph: "close", label: "放弃", keys: () => "Esc", run: closeSnip },
  { id: "pin", glyph: "pin", label: "钉在屏上", run: () => void finish("pin") },
  { id: "saveAs", glyph: "download", label: "另存为…", keys: () => "⇧⌘S", run: () => void finish("saveAs") },
  { id: "save", glyph: "folderInput", label: "存进当前组（只存图）", keys: () => "⌘S", run: () => void finish("save") },
  { id: "mark", glyph: "pen", label: "批注 · 记成一条（下面写了字就带上它）", keys: () => keysOf("snipMark"), run: () => void finish("mark"), on: true },
  { id: "copy", glyph: "copy", label: "复制", keys: () => "回车 或 ⌘C", run: () => void finish("copy"), on: true, strong: true },
];

function Toolbar(p: { at: Point }) {
  const abs = (id: string) => ({ position: "absolute" as const, left: slotOf(id).x, top: SP.s4 });
  const sep = (id: string) => (
    <View style={{ position: "absolute", left: slotOf(id).x, top: (ROW - SEP.h) / 2 }}>
      <Separator vertical length={SEP.h} />
    </View>
  );
  const tipOf = (id: string, label: string, keys?: string) => hint(() => ({ id, label, keys }));
  return (
    <View
      testID="snip-bar"
      onPress={() => {}}
      style={{ ...paper(R.button + 2), position: "absolute", left: p.at.x, top: p.at.y, width: BAR.w, height: BAR.h }}
    >
      {TOOLS.map((t) => (
        <>
          <View style={abs(t.id)}>
            <ToolSlot t={t.id} label={t.label} />
          </View>
          <View style={abs(t.id + "-more")}>
            <MoreSlot t={t.id} label={t.label} />
          </View>
        </>
      ))}
      {sep("sep-1")}
      <View style={abs("eraser")}>
        <ToolButton id="snip-eraser" name="eraser" label="橡皮擦" on={tool() === "eraser"} action={() => pickTool("eraser")} onHover={hint(() => ({ id: "eraser", label: "橡皮擦 · 点哪一笔擦哪一笔", keys: keysOf("eraser") }))} />
      </View>
      <View style={abs("undo")}>
        <ToolButton id="snip-undo" name="undo" label="撤销" disabled={!canUndo() && !typing()} action={undoInk} onHover={tipOf("undo", "撤销", "⌘Z")} />
      </View>
      <View style={abs("redo")}>
        <ToolButton id="snip-redo" name="redo" label="重做" disabled={!canRedo()} action={redoInk} onHover={tipOf("redo", "重做", "⇧⌘Z")} />
      </View>
      {sep("sep-2")}
      {OUT.map((o) => (
        <View style={abs(o.id)}>
          <ToolButton
            id={"snip-" + o.id}
            name={o.glyph}
            label={o.label}
            on={o.on}
            strong={o.strong}
            disabled={o.id !== "cancel" && busy()}
            action={() => {
              tipOn.set(null);
              o.run();
            }}
            onHover={hint(() => ({ id: o.id, label: o.label, keys: o.keys?.() }))}
          />
        </View>
      ))}
      <NoteRow />
    </View>
  );
}

// 工具条下方的一行批注（与拾取时的输入框同一套打字手感）：写一句回车，就带着画好的图记成一条；不写回车照旧复制。
// 不自己拿焦点：工具键（R、A…）不带修饰键，焦点在这里时会打成字；点回画面就把焦点放掉
let noteInput: InputRef | undefined;
function NoteRow() {
  const caret = inkCaret(C.mark);
  return (
    <View
      style={{
        position: "absolute",
        left: SP.s4,
        right: SP.s4,
        top: ROW,
        height: NOTE.h,
        flexDirection: "row",
        alignItems: "center",
        borderRadius: R.input - 2,
        borderWidth: 1,
        borderColor: note().trim() ? C.mark : C.lineStrong,
        backgroundColor: C.paper,
        paddingHorizontal: SP.s8,
      }}
    >
      <View style={{ flex: 1, position: "relative", height: NOTE.line }}>
        <Input
          ref={(r) => (noteInput = r)}
          testID="snip-note"
          caret={false}
          onCaretMove={(e) => caret.move(e.bounds)}
          onFocus={caret.focus}
          onBlur={caret.blur}
          value={note()}
          placeholder="写一句，回车记成批注 · 不写字回车、双击选区就是复制"
          onChange={(e) => note.set(e.value)}
          onSubmit={() => void finish(note().trim() ? "mark" : "copy")}
          style={{ width: "100%", height: NOTE.line, lineHeight: NOTE.line, fontFamily: F.ui, fontSize: T.base, color: C.ink, placeholderColor: C.faint, borderWidth: 0 }}
        />
        {caret.view}
      </View>
    </View>
  );
}

// ============================================================================
//  二级菜单：Mark 自己画的一块纸，从工具条那一侧浮出（与其他浮层同一个弹簧）。
//  一行样式（形状另有实心），一行粗细，两行颜色（十二色），一行最近用过的颜色加「自选」（点开取色器，见 ColorPicker）；点了就换，菜单不收，点画面或 Esc 收起
// ============================================================================
const SWATCH = 22;
const MENU = { pad: SP.s12, row: BUTTON, gap: SP.s8 };
const MENU_W = 2 * MENU.pad + 6 * SWATCH + 5 * SP.s4 + 2;
// 粗细这一行写什么：线宽、文字字号、编号大小、马赛克格子；模糊没有粗细
const sizeRow = (t: Tool, kind: Kind) => !(t === "mosaic" && kind === "blur");
const colorRows = (t: Tool) => t !== "mosaic";
function menuHeight(t: Tool): number {
  const st = styles()[t];
  const kinds = KINDS[t].length > 1;
  // 第三段：最近用过（有才写标题）加「自选」一行；开着取色器时再接上它
  const custom = colorRows(t) ? (recent().length ? Z.tip / 2 + SP.s4 : 0) + SWATCH + (picker() ? SP.s8 + PICKER_H : 0) : 0;
  const rows = [kinds ? MENU.row : 0, sizeRow(t, st.kind) ? SWATCH : 0, colorRows(t) ? 2 * SWATCH + SP.s4 : 0, custom].filter((h) => h > 0);
  // 行与行之间一道发丝线，上下各留 gap
  return 2 * MENU.pad + rows.reduce((a, b) => a + b, 0) + (rows.length - 1) * (2 * MENU.gap + 1) + 2;
}

// 菜单里的一格：选中的描一圈墨色
function Option(p: { id: string; label: string; on: boolean; onPress: () => void; w?: number; children: JSX.Element }) {
  const w = p.w ?? SWATCH;
  return (
    <View
      testID={p.id}
      role="radio"
      accessibilityLabel={p.label}
      accessibilityState={{ checked: p.on }}
      tooltip={p.label}
      onPress={p.onPress}
      style={{
        ...springy("snappy"),
        width: w,
        height: w,
        borderRadius: w > SWATCH ? R.button - 2 : R.pill,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1.5,
        borderColor: p.on ? C.ink : C.transparent,
        backgroundColor: p.on && w > SWATCH ? STATE.on.surface : C.transparent,
        cursor: "pointer",
      }}
      hoverStyle={{ backgroundColor: w > SWATCH ? STATE.hover.surface : C.transparent, borderColor: p.on ? C.ink : C.lineStrong }}
    >
      {p.children}
    </View>
  );
}
// 样式小样：箭头、编号与文字的几种看图标分不出，用同一个 drawShapes 画一个小的
const SAMPLE = 20;
function sample(t: Tool, kind: Kind, color: string): Shape[] {
  const base = { tool: t, kind, color, size: 0 as Size, fill: false };
  // 手写箭头的小样就是一笔弯的
  if (t === "arrow" && kind === "curve") return [{ ...base, points: [{ x: 3, y: 17 }, { x: 5, y: 10 }, { x: 10, y: 5 }, { x: 17, y: 4 }] }];
  if (t === "arrow") return [{ ...base, points: [{ x: 3, y: 17 }, { x: 17, y: 3 }] }];
  if (t === "number") return [{ ...base, points: [{ x: SAMPLE / 2, y: SAMPLE / 2 }], n: 1 }];
  return [{ ...base, points: [{ x: 3, y: 2 }], text: "文" }];
}
function KindIcon(p: { t: Tool; kind: Kind; color: string }) {
  if (p.t === "arrow" || p.t === "number" || p.t === "text")
    return (
      <Canvas
        style={{ width: SAMPLE, height: SAMPLE, pointerEvents: "none" }}
        draw={(cx) => {
          if (p.t === "number") {
            // 小样里编号要缩一点才放得下
            cx.translate(SAMPLE / 2, SAMPLE / 2);
            cx.scale(0.85, 0.85);
            cx.translate(-SAMPLE / 2, -SAMPLE / 2);
          }
          drawShapes(cx, sample(p.t, p.kind, p.color), { x: 0, y: 0 });
        }}
      />
    );
  return <Icon name={KIND[p.kind].glyph} size={Z.iconSm + 2} color={p.color} />;
}
const SIZES: Size[] = [0, 1, 2, 3];
const SIZE_LABEL = ["细", "中", "粗", "特粗"];
function SizeMark(p: { t: Tool; k: Size }) {
  if (p.t === "text")
    return <Text style={{ fontFamily: F.ui, fontSize: T.meta + 2 * p.k, color: C.ink, fontWeight: T.semibold, pointerEvents: "none" }}>A</Text>;
  const d = p.t === "number" ? 6 + 2 * p.k : p.t === "mosaic" ? 5 + 3 * p.k : INK.widths[p.k]! + 2;
  return <View style={{ width: d, height: d, borderRadius: p.t === "mosaic" ? R.dot : R.pill, backgroundColor: C.ink, pointerEvents: "none" }} />;
}
function Row(p: { children: JSX.Element; h: number }) {
  return <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s4, height: p.h }}>{p.children}</View>;
}
function Menu(p: { t: Tool; at: Pop }) {
  const t = p.t;
  const st = () => styles()[t];
  const motion = enter(4 * p.at.from, 0.98);
  const line = () => <Separator inset={0} />;
  const swatch = (c: string, id: string, label: string) => (
    <Option id={id} label={label} on={st().color === c} onPress={() => setStyle(t, { color: c })}>
      <View style={{ width: SWATCH - 8, height: SWATCH - 8, borderRadius: R.pill, backgroundColor: c, borderWidth: 1, borderColor: C.line, pointerEvents: "none" }} />
    </Option>
  );
  const name = TOOLS.find((x) => x.id === t)!.label;
  return (
    <View
      testID="snip-menu"
      accessibilityLabel={`${name}的样式`}
      onPress={() => {}}
      style={{ ...paper(R.card), ...motion, position: "absolute", left: p.at.x, top: p.at.top, bottom: p.at.bottom, width: MENU_W, padding: MENU.pad, gap: MENU.gap }}
    >
      {KINDS[t].length > 1 ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s2, height: MENU.row }}>
            {(KINDS[t] as readonly Kind[]).map((k) => (
              <Option id={`snip-kind-${k}`} label={KIND[k].label} w={BUTTON} on={st().kind === k} onPress={() => setStyle(t, { kind: k })}>
                <KindIcon t={t} kind={k} color={st().color} />
              </Option>
            ))}
            {t === "shape" ? (
              <>
                <View style={{ flex: 1 }} />
                <Option id="snip-fill" label={st().fill ? "实心（点了改空心）" : "空心（点了改实心）"} w={BUTTON} on={st().fill} onPress={() => setStyle(t, { fill: !st().fill })}>
                  <Icon name="bucket" size={Z.iconSm + 2} color={st().fill ? st().color : C.sub} />
                </Option>
              </>
            ) : null}
          </View>
          {sizeRow(t, st().kind) || colorRows(t) ? line() : null}
        </>
      ) : null}
      {sizeRow(t, st().kind) ? (
        <>
          <Row h={SWATCH}>
            {SIZES.map((k) => (
              <Option id={`snip-size-${k}`} label={t === "text" ? `字号 ${INK.text[k]}` : t === "mosaic" ? `格子 ${SIZE_LABEL[k]}` : `粗细 ${SIZE_LABEL[k]}`} on={st().size === k} onPress={() => setStyle(t, { size: k })}>
                <SizeMark t={t} k={k} />
              </Option>
            ))}
          </Row>
          {colorRows(t) ? line() : null}
        </>
      ) : null}
      {colorRows(t) ? (
        <View style={{ gap: SP.s4 }}>
          <Row h={SWATCH}>{INK.colors.slice(0, 6).map((c, i) => swatch(c, `snip-color-${i}`, `颜色 ${i + 1}`))}</Row>
          <Row h={SWATCH}>{INK.colors.slice(6).map((c, i) => swatch(c, `snip-color-${i + 6}`, `颜色 ${i + 7}`))}</Row>
        </View>
      ) : null}
      {colorRows(t) ? (
        <>
          {line()}
          <View style={{ gap: SP.s4 }}>
            {recent().length ? <Text style={{ fontFamily: F.ui, fontSize: T.meta, color: C.meta, height: Z.tip / 2 }}>最近用过</Text> : null}
            <Row h={SWATCH}>
              {recent().map((c, i) => swatch(c, `snip-recent-${i}`, `最近 ${i + 1}`))}
              <View style={{ flex: 1 }} />
              <Option id="snip-custom" label={picker() ? "收起自选颜色" : "自选颜色"} on={!!picker()} onPress={togglePicker}>
                <HueRing />
              </Option>
            </Row>
          </View>
          {picker() ? <ColorPicker w={MENU_W - 2 * MENU.pad - 2} /> : null}
        </>
      ) : null}
    </View>
  );
}

// 「自选」的样子：一圈色相环，一眼看出是任意颜色
const HUE_STEPS = 12;
function HueRing() {
  const d = SWATCH - 8;
  return (
    <Canvas
      style={{ width: d, height: d, pointerEvents: "none" }}
      draw={(cx) => {
        cx.lineWidth = 3;
        for (let i = 0; i < HUE_STEPS; i++) {
          const a = (i / HUE_STEPS) * 2 * Math.PI - Math.PI / 2;
          cx.beginPath();
          cx.arc(d / 2, d / 2, d / 2 - 1.5, a, a + (2 * Math.PI) / HUE_STEPS + 0.02);
          cx.strokeStyle = hexOf({ h: (i / HUE_STEPS) * 360, s: 0.85, v: 0.95 });
          cx.stroke();
        }
      }}
    />
  );
}

// 二级菜单与提示放哪：工具条在选区下方就往下浮，否则往上；下面放不下也往上。左边对齐那个工具，夹进可见区
// 往上浮时按底边定位（bottom 为离层底的距离）：菜单里多出一行（最近用过）时往上长，不压住工具条
type Pop = { x: number; top?: number; bottom?: number; from: 1 | -1 };
function popAt(bar: Point, r: Rect, visible: Rect, layerH: number, anchorX: number, h: number): Pop {
  const x = clamp(anchorX, visible.x + GAP, visible.x + visible.w - MENU_W - GAP);
  const below = bar.y >= r.y + r.h && bar.y + BAR.h + SP.s4 + h <= visible.y + visible.h;
  if (below) return { x, top: bar.y + BAR.h + SP.s4, from: -1 };
  return { x, bottom: layerH - Math.max(visible.y + h, bar.y - SP.s4), from: 1 };
}
const TIP_W = 280;
function BarTip(p: { bar: Point; r: Rect; visible: Rect; text: TipText }) {
  const slot = slotOf(p.text.id);
  const cx = p.bar.x + 1 + slot.x + slot.w / 2;
  const below = p.bar.y >= p.r.y + p.r.h && p.bar.y + BAR.h + SP.s4 + Z.tip <= p.visible.y + p.visible.h;
  const left = clamp(cx - TIP_W / 2, p.visible.x, p.visible.x + p.visible.w - TIP_W);
  return (
    <View style={{ position: "absolute", left, top: below ? p.bar.y + BAR.h + SP.s4 : p.bar.y - SP.s4 - Z.tip, width: TIP_W, alignItems: "center", pointerEvents: "none" }}>
      <Tip id="snip-tip" label={p.text.label} keys={p.text.keys} from={below ? -1 : 1} />
    </View>
  );
}

// 打字：落在点下处，字号、颜色与带不带底跟着文字工具；框跟着字变宽、换行变高（不用滚着看前面），宽到屏边才折行。
// 回车收下，⇧回车换行，点别处也收下，Esc 放弃这段字
const TYPE_MIN = 160;
function TextBox(p: { at: Point; maxW: number }) {
  const st = () => styles().text;
  const label = () => st().kind === "label";
  const px = () => INK.text[st().size]!;
  const size = () => textExtent(typing()?.text ?? "", st().size);
  const w = () => Math.max(Math.min(TYPE_MIN, p.maxW), Math.min(p.maxW, size().w + 2 * px()));
  const grown = signal(0); // 折行后真实的高（宽到屏边时）
  return (
    <View style={{ position: "absolute", left: p.at.x - SP.s4, top: p.at.y - SP.s4, borderWidth: 1, borderColor: C.mark, borderStyle: "dashed", padding: SP.s2 }}>
      <Input
        testID="snip-typing"
        autoFocus
        multiline
        submitBehavior="submit"
        value={typing()?.text ?? ""}
        placeholder="写点什么，回车收下"
        onChange={(e) => typing.set({ ...typing()!, text: e.value })}
        onContentSizeChange={(e) => grown.set(e.size.height)}
        onSubmit={commitText}
        style={{
          width: w(),
          height: Math.max(size().h, grown(), px() * 1.25),
          lineHeight: px() * 1.25,
          fontFamily: F.ui,
          fontSize: INK.text[st().size],
          fontWeight: T.semibold,
          color: label() ? (st().color === C.inverse ? C.strong : C.inverse) : st().color,
          backgroundColor: label() ? st().color : C.transparent,
          borderRadius: label() ? R.xs : 0,
          borderWidth: 0,
        }}
      />
    </View>
  );
}

// 一块屏上的截图层；SnipWindow 把它装进盖满这块屏的窗口，预览把它铺在假桌面上
export function SnipLayer(p: { screen: Screen }) {
  const s = p.screen;
  const local = (r: Rect) => toLocal(r, s);
  const global = (q: Point): Point => ({ x: q.x + s.frame.x, y: q.y + s.frame.y });
  const at = signal<Point | null>(null); // 指针（全局）：换光标用
  const cursor = () => {
    const r = sel(),
      q = at();
    if (!r || !q) return "crosshair";
    const h = handleAt(r, q) ?? growHandle(r, q); // 选区外：按下就往那边拉大
    if (h) return CURSOR[h];
    return tool() ? (tool() === "text" ? "text" : tool() === "eraser" ? "pointer" : "crosshair") : "move";
  };
  // 悬停吸附的框（本屏坐标）：只在目标真的变了时推一次弹簧；这棵子树只在出现与消失时重建，换目标只滑过去
  const hovered: Hovered = { box: createMotion(), chip: createMotion(), shown: null };
  const lit = computed(() => (sel() || !hoverRect() ? null : local(hoverRect()!)), {
    equals: (a, b) => a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h),
  });
  const litHere = computed(() => !!lit());
  effect(() => {
    const r = lit();
    if (platform.os !== "windows") untracked(() => hoverTo(hovered, r, r ? chipAt(r, local(s.visible)) : { x: 0, y: 0 }));
  });
  // 子树只在出现与消失时重建：冻结的画面换了才换图，打字时输入框不重建（不然每打一个字丢一次焦点）
  const frozen = computed(() => session()?.snap?.image ?? null);
  const picking = computed(() => !!picker());
  const typingAt = computed(() => typing()?.at ?? null);
  // 标注的摘要：无头测试读不到画布里画了什么，读这句
  const summary = () => shapes().map(describeShape).join(" ");
  // 菜单只在开、关、换工具与选区变时重建（换颜色、样式不重建，不再弹一次）；朝哪边浮按开的那一刻的高度定
  const popMenu = (t: Tool) => {
    const r = local(sel()!),
      v = local(s.visible);
    const bar = barAt(r, v);
    return <Menu t={t} at={popAt(bar, r, v, s.frame.h, bar.x + 1 + slotOf(t).x, untracked(() => menuHeight(t)))} />;
  };
  return (
    <View
      style={{ flex: 1 }}
      // 右键或按一下滚轮：直接钉在屏上（菜单、工具条上的右键也算，截图层里没有别的右键菜单）
      onContextMenu={pinNow}
      onMouseUp={(e) => e.button === "middle" && pinNow()}
    >
      {frozen() ? (
        <Image testID="snip-frozen" src={imageURL(frozen()!)} style={{ position: "absolute", left: 0, top: 0, width: s.frame.w, height: s.frame.h, pointerEvents: "none" }} />
      ) : null}
      {/* 组件体只跑一次：放进表达式里，选区或吸附的框一变就重画压暗 */}
      {sel() ? (
        <Dim hole={local(sel()!)} w={s.frame.w} h={s.frame.h} />
      ) : litHere() ? (
        platform.os === "windows" ? <Dim hole={lit()} w={s.frame.w} h={s.frame.h} /> : null
      ) : (
        <Dim hole={null} w={s.frame.w} h={s.frame.h} />
      )}
      <Canvas
        testID="snip-ink"
        accessibilityLabel={summary()}
        style={{ position: "absolute", left: 0, top: 0, width: s.frame.w, height: s.frame.h, pointerEvents: "none" }}
        draw={(cx) => {
          // 正在改的那段字先藏起来（输入框盖在原处）
          const editing = typing()?.edit;
          const kept = editing === undefined ? shapes() : shapes().filter((_, k) => k !== editing);
          const all = drawing() ? [...kept, drawing()!] : kept;
          const r = sel();
          if (r && all.length) drawShapes(cx, all, { x: s.frame.x, y: s.frame.y }, session()?.snap ?? undefined, r);
        }}
      />
      <View
        testID="snip-surface"
        style={{ position: "absolute", left: 0, top: 0, width: s.frame.w, height: s.frame.h, backgroundColor: INK.catch, cursor: cursor() }}
        onMouseMove={(e) => {
          const g = global(e.pagePosition);
          at.set(g);
          snipHover(g);
        }}
        onTouchStart={(e) => {
          noteInput?.blur();
          snipDown(global({ x: e.pageX, y: e.pageY }));
        }}
        onTouchMove={(e) => snipDrag(global({ x: e.pageX, y: e.pageY }))}
        onTouchEnd={(e) => snipUp(global({ x: e.pageX, y: e.pageY }))}
        onTouchCancel={(e) => snipUp(global({ x: e.pageX, y: e.pageY }))}
      />
      {sel() ? (
        <Selection r={local(sel()!)} live={dragging()} />
      ) : litHere() ? (
        // On Windows a scaled 1pt edge rounds before stretching at fractional DPI.
        // Lay out the border, mask and size label from the same local rectangle.
        platform.os === "windows" ? (
          <>
            <View
              testID="snip-hover"
              accessibilityLabel={`吸附 ${lit()!.x},${lit()!.y} ${lit()!.w}×${lit()!.h}`}
              style={{ position: "absolute", left: lit()!.x, top: lit()!.y, width: lit()!.w, height: lit()!.h, borderWidth: HOVER_EDGE, borderColor: C.mark, pointerEvents: "none" }}
            />
            <Chip id="snip-size" text={pixelSize()} at={chipAt(lit()!, local(s.visible))} />
          </>
        ) : <HoverGlide g={hovered} w={s.frame.w} h={s.frame.h} label={lit() ? `吸附 ${lit()!.x},${lit()!.y} ${lit()!.w}×${lit()!.h}` : ""} size={pixelSize()} />
      ) : null}
      {sel() ? <Chip id="snip-size" text={pixelSize()} at={chipAt(local(sel()!), local(s.visible))} /> : null}
      {typingAt() ? <TextBox at={local({ ...typingAt()!, w: 0, h: 0 })} maxW={local(s.visible).x + local(s.visible).w - local({ ...typingAt()!, w: 0, h: 0 }).x - GAP} /> : null}
      {sel() && !dragging() ? <Toolbar at={barAt(local(sel()!), local(s.visible))} /> : null}
      {sel() && !dragging() && menu() ? (picking(), popMenu(menu()!)) : null}
      {sel() && !dragging() && !menu() && tipOn() ? (
        <BarTip bar={barAt(local(sel()!), local(s.visible))} r={local(sel()!)} visible={local(s.visible)} text={tipOn()!} />
      ) : null}
      {sel() ? null : <Hint visible={local(s.visible)} />}
    </View>
  );
}
// 标注的摘要（画布的无障碍名）：样式名，实心加 +fill，文字与编号带上内容
function describeShape(x: Shape): string {
  switch (x.tool) {
    case "shape":
      return x.kind + (x.fill && x.kind !== "line" ? "+fill" : "");
    case "arrow":
      return x.kind === "single" ? "arrow" : "arrow-" + x.kind;
    case "text":
      return (x.kind === "label" ? "label:" : "text:") + x.text;
    case "number":
      return "number:" + badgeText(x);
    default:
      return x.kind;
  }
}
// 尺寸签：选区左上角的上方，放不下就在里面
const chipAt = (r: Rect, visible: Rect): Point => ({
  x: clamp(r.x, visible.x + GAP, visible.x + visible.w - 120),
  y: r.y - GAP - CHIP.h >= visible.y ? r.y - GAP / 2 - CHIP.h : r.y + GAP / 2,
});

function Hint(p: { visible: Rect }) {
  return (
    <View style={{ position: "absolute", left: p.visible.x, top: p.visible.y + p.visible.h - Z.tip - SP.s20, width: p.visible.w, alignItems: "center", pointerEvents: "none" }}>
      <View testID="snip-hint" style={{ ...paper(R.pill), height: Z.tip + 4, paddingHorizontal: SP.s12, justifyContent: "center" }}>
        <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.ink }}>单击选窗口或控件 · 拖动框一块 · Esc 退出</Text>
      </View>
    </View>
  );
}

// 要键盘：与拾取层同一套（窗口真正出现前要不到，隔一会儿再要）
const KEY = { tries: 12, every: M.instant };
async function takeKeyboard(frame: Rect) {
  for (let i = 0; i < KEY.tries; i++) {
    if (!session()) return;
    Window.get("snip")?.focus();
    if (await osAsync().takeKeyboard(frame).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, KEY.every));
  }
}

// 这次截图在哪块屏：只在开始与结束时变（截下的画面到了也不变），窗口不因此重建
const screenOf = computed(() => session()?.screen ?? null);
export function SnipWindow() {
  // 只跟着开关与「要回键盘」走
  effect(() => {
    const s = screenOf();
    keyTick();
    if (s) untracked(() => void takeKeyboard(s.frame));
  });
  return (
    <>
      {screenOf() ? (
        <Window
          id="snip"
          kind="overlay"
          title="Mark 截图"
          frame="none"
          transparent
          shadow={false}
          level="aboveDock"
          workspaces="all"
          activate={false}
          focusable
          closeOnBlur={false}
          closeOnEscape={false}
          closeOnPress={false}
          pointerEvents="auto"
          defaultPosition={{ x: screenOf()!.frame.x, y: screenOf()!.frame.y }}
          defaultSize={{ width: screenOf()!.frame.w, height: screenOf()!.frame.h }}
        >
          <SnipLayer screen={screenOf()!} />
        </Window>
      ) : null}
    </>
  );
}
