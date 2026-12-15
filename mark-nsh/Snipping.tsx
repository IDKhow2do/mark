/**
 * [INPUT]: 依赖 snip 的截图状态与动作、ink 的 drawShapes 与工具类型、design 的颜色、INK 与组件（ToolButton、Separator、paper）、geometry 的 clamp / toLocal，
 *           system 的 takeKeyboard，NSH 的 Canvas、Image、Input、Text、View、effect、untracked 与 nsh/desktop 的 Window。
 * [OUTPUT]: 提供 SnipWindow（截图层：盖住指针所在那块屏的一扇窗）、SnipLayer（单屏内容，预览直接铺用）、BAR（工具条的大小）、barAt（工具条放哪）。
 * [POS]: 截图的界面。画冻结的那一屏、选区外压暗、选区边框与八个把手、像素尺寸、标注（与导出同一个 drawShapes）、文字输入、工具条；
 *        判断都交给 snip.ts。还没选时悬停吸附的窗口或控件描一圈并露出尺寸，底部一句怎么用。
 *        截图层与拾取层一样是不激活应用的面板：focus 后请系统层把它定为键盘窗口（打字、Esc、⌘C），前台仍是原应用。
 *        冻结的画面还在路上时（系统层写原图要一会儿）底下是活的屏幕，压暗照样盖着，看起来一样。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { Canvas, computed, effect, Image, signal, Text, untracked, View, type JSX } from "nsh";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { C, F, INK, M, paper, R, Separator, SP, T, ToolButton, Z, type Glyph } from "./design";
import { clamp, toLocal, type Screen } from "./geometry";
import { drawShapes, type Size, type Tool } from "./ink";
import type { Point, Rect } from "./os";
import {
  busy,
  canRedo,
  canUndo,
  closeSnip,
  color,
  commitText,
  dragging,
  drawing,
  finish,
  handleAt,
  handlesOf,
  hoverRect,
  keyTick,
  pickTool,
  pixelSize,
  redoInk,
  sel,
  session,
  shapes,
  size,
  snipDown,
  snipDrag,
  snipHover,
  snipUp,
  tool,
  typing,
  undoInk,
  type Handle,
} from "./snip";
import { osAsync } from "./system";

const TOOLS: { id: Tool; glyph: Glyph; label: string }[] = [
  { id: "rect", glyph: "square", label: "矩形" },
  { id: "arrow", glyph: "arrow", label: "箭头" },
  { id: "pen", glyph: "penLine", label: "画笔" },
  { id: "marker", glyph: "marker", label: "荧光笔" },
  { id: "text", glyph: "text", label: "文字" },
  { id: "number", glyph: "numbered", label: "编号" },
  { id: "mosaic", glyph: "mosaic", label: "打码" },
];
const BUTTON = 28; // 面板里的方钮（ToolButton 默认大小）
const SWATCH = 18;
// 工具条：7 个工具、6 种颜色、3 档粗细、撤销重做、放弃与 4 个收尾动作，4 道分隔线
export const BAR = { w: 16 * BUTTON + 9 * SWATCH + 4 * (1 + 2 * SP.s4) + 27 * SP.s2 + 2 * SP.s4 + 2, h: BUTTON + 2 * SP.s4 + 2 };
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

// 颜色与粗细：小圆点，选中的描一圈
function Swatch(p: { id: string; on: boolean; label: string; onPress: () => void; children: JSX.Element }) {
  return (
    <View
      testID={p.id}
      role="button"
      accessibilityLabel={p.label}
      accessibilityState={{ selected: p.on }}
      onPress={p.onPress}
      style={{
        width: SWATCH,
        height: SWATCH,
        borderRadius: R.pill,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1.5,
        borderColor: p.on ? C.ink : C.transparent,
        cursor: "pointer",
      }}
    >
      {p.children}
    </View>
  );
}
const SIZE_LABEL = ["细", "中", "粗"];

function Toolbar(p: { at: Point }) {
  const sep = () => <Separator vertical length={18} inset={SP.s4} />;
  return (
    <View
      testID="snip-bar"
      onPress={() => {}}
      style={{
        ...paper(R.button + 2),
        position: "absolute",
        left: p.at.x,
        top: p.at.y,
        width: BAR.w,
        height: BAR.h,
        flexDirection: "row",
        alignItems: "center",
        gap: SP.s2,
        paddingHorizontal: SP.s4,
      }}
    >
      {TOOLS.map((t) => (
        <ToolButton id={"snip-" + t.id} name={t.glyph} label={t.label} tip on={tool() === t.id} action={() => pickTool(t.id)} />
      ))}
      {sep()}
      {INK.colors.map((c, i) => (
        <Swatch id={"snip-color-" + i} label={"颜色 " + (i + 1)} on={color() === c} onPress={() => color.set(c)}>
          <View style={{ width: SWATCH - 6, height: SWATCH - 6, borderRadius: R.pill, backgroundColor: c, borderWidth: 1, borderColor: C.line }} />
        </Swatch>
      ))}
      {sep()}
      {([0, 1, 2] as Size[]).map((k) => (
        <Swatch id={"snip-size-" + k} label={"粗细 " + SIZE_LABEL[k]} on={size() === k} onPress={() => size.set(k)}>
          <View style={{ width: INK.widths[k]! + 2, height: INK.widths[k]! + 2, borderRadius: R.pill, backgroundColor: C.ink }} />
        </Swatch>
      ))}
      {sep()}
      <ToolButton id="snip-undo" name="undo" label="撤销 ⌘Z" tip disabled={!canUndo() && !typing()} action={undoInk} />
      <ToolButton id="snip-redo" name="redo" label="重做 ⇧⌘Z" tip disabled={!canRedo()} action={redoInk} />
      {sep()}
      <ToolButton id="snip-cancel" name="close" label="放弃 · Esc" tip action={closeSnip} />
      <ToolButton id="snip-pin" name="pin" label="钉在屏上" tip disabled={busy()} action={() => void finish("pin")} />
      <ToolButton id="snip-saveAs" name="download" label="另存为… ⇧⌘S" tip disabled={busy()} action={() => void finish("saveAs")} />
      <ToolButton id="snip-save" name="folderInput" label="存进当前组 ⌘S" tip disabled={busy()} action={() => void finish("save")} />
      <ToolButton id="snip-copy" name="check" label="复制 · 回车 或 ⌘C" tip on strong disabled={busy()} action={() => void finish("copy")} />
    </View>
  );
}

// 打字：落在点下处，字号与颜色跟着工具条；回车收下，点别处也收下，Esc 放弃这段字
function TextBox(p: { at: Point }) {
  return (
    <View style={{ position: "absolute", left: p.at.x - SP.s4, top: p.at.y - SP.s4, borderWidth: 1, borderColor: C.mark, borderStyle: "dashed", padding: SP.s2 }}>
      <Input
        testID="snip-typing"
        autoFocus
        value={typing()?.text ?? ""}
        placeholder="写点什么，回车收下"
        onChange={(e) => typing.set({ ...typing()!, text: e.value })}
        onSubmit={commitText}
        style={{ minWidth: 160, fontFamily: F.ui, fontSize: INK.text[size()], fontWeight: T.semibold, color: color(), backgroundColor: C.transparent, borderWidth: 0 }}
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
    const h = handleAt(r, q);
    if (h) return CURSOR[h];
    const inside = q.x >= r.x && q.y >= r.y && q.x < r.x + r.w && q.y < r.y + r.h;
    return inside ? (tool() ? (tool() === "text" ? "text" : "crosshair") : "move") : shapes().length ? "default" : "crosshair";
  };
  const hole = () => sel() ?? hoverRect();
  // 子树只在出现与消失时重建：冻结的画面换了才换图，打字时输入框不重建（不然每打一个字丢一次焦点）
  const frozen = computed(() => session()?.snap?.image ?? null);
  const typingAt = computed(() => typing()?.at ?? null);
  // 标注的摘要：无头测试读不到画布里画了什么，读这句
  const summary = () => shapes().map((x) => x.tool + (x.text ? ":" + x.text : x.n ? ":" + x.n : "")).join(" ");
  return (
    <View style={{ flex: 1 }}>
      {frozen() ? (
        <Image testID="snip-frozen" src={"file://" + frozen()} style={{ position: "absolute", left: 0, top: 0, width: s.frame.w, height: s.frame.h, pointerEvents: "none" }} />
      ) : null}
      {/* 组件体只跑一次：放进表达式里，选区或吸附的框一变就重画压暗 */}
      {hole() ? <Dim hole={local(hole()!)} w={s.frame.w} h={s.frame.h} /> : <Dim hole={null} w={s.frame.w} h={s.frame.h} />}
      <Canvas
        testID="snip-ink"
        accessibilityLabel={summary()}
        style={{ position: "absolute", left: 0, top: 0, width: s.frame.w, height: s.frame.h, pointerEvents: "none" }}
        draw={(cx) => {
          const all = drawing() ? [...shapes(), drawing()!] : shapes();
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
        onTouchStart={(e) => snipDown(global({ x: e.pageX, y: e.pageY }))}
        onTouchMove={(e) => snipDrag(global({ x: e.pageX, y: e.pageY }))}
        onTouchEnd={(e) => snipUp(global({ x: e.pageX, y: e.pageY }))}
        onTouchCancel={(e) => snipUp(global({ x: e.pageX, y: e.pageY }))}
      />
      {sel() ? (
        <Selection r={local(sel()!)} live={dragging()} />
      ) : hoverRect() ? (
        <View
          testID="snip-hover"
          style={{ position: "absolute", ...box(local(hoverRect()!)), borderWidth: 2, borderColor: C.mark, pointerEvents: "none" }}
        />
      ) : null}
      {hole() ? <Chip id="snip-size" text={pixelSize()} at={chipAt(local(hole()!), local(s.visible))} /> : null}
      {typingAt() ? <TextBox at={local({ ...typingAt()!, w: 0, h: 0 })} /> : null}
      {sel() && !dragging() ? <Toolbar at={barAt(local(sel()!), local(s.visible))} /> : null}
      {sel() ? null : <Hint visible={local(s.visible)} />}
    </View>
  );
}
const box = (r: Rect) => ({ left: r.x, top: r.y, width: r.w, height: r.h });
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
