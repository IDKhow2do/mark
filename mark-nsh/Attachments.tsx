/**
 * [INPUT]: 依赖 attach 的编号与指代、projects 的 removePasted、dock 的把手位置与屏幕、geometry 的 screenAt / center、
 *           self 的部件登记、design 的变量与组件，NSH 的 Image、View、Text、signal、effect、untracked 与 nsh/desktop 的 Window。
 * [OUTPUT]: 提供 Attachments（一排粘贴图的方形缩略图：左下角 #k，悬停出 ×，点开看大图；去掉后一段时间内可撤销）、
 *           hasUndo（这条还有撤销可点），viewing / openViewer / closeViewer / stepViewer（看大图的状态与动作）、ImageViewer（看大图：压暗、按屏幕放下、滚轮与捏合缩放）、
 *           ViewerWindow（盖住把手所在屏幕的看图窗口，给面板与审阅下拉用）。
 * [POS]: 粘贴图片的界面：就地输入框（Stage 里，看图画在拾取层里，键盘不换窗口）与面板的批注行（看图开一扇窗口）共用。
 *        去掉一张：从这条与说明里的「[图片 #k]」拿掉，撤销的时限（M.toast）过了才删文件（projects.removePasted）。
 *        Esc 先关看图、←/→ 换一张由 Mark.tsx 绑定；看图开着时面板与审阅下拉不因失焦收起。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { imageURL } from "./imagePath";
import { effect, Image, signal, Text, untracked, View } from "nsh";
import { Window } from "nsh/desktop";
import { dropToken, imageNo, pastedOf, pictureName } from "./attach";
import { alpha, C, ease, F, M, paper, R, SCRIM, SP, T, Z } from "./design";
import { dock, screens } from "./dock";
import { center, screenAt } from "./geometry";
import { removePasted } from "./projects";
import { part } from "./self";

// ============================================================================
//  看大图
// ============================================================================

// host：画在哪。stage 是拾取层里（就地输入框），window 是单开一扇窗（面板、审阅下拉）；from 为关掉后把键盘还给哪扇窗口
export type Viewing = { path: string; shots: string[]; index: number; host: "stage" | "window"; from?: string };
export const viewing = signal<Viewing | null>(null);
const zoom = signal(1);
const ZOOM = { min: 1, max: 5, wheel: 0.0025, notch: 0.12 };
export function openViewer(v: Viewing) {
  zoom.set(1);
  viewing.set(v);
}
export function closeViewer() {
  const was = viewing();
  viewing.set(null);
  if (was?.from) Window.get(was.from)?.focus();
}
export function stepViewer(by: 1 | -1) {
  const v = viewing();
  if (!v || v.shots.length < 2) return;
  zoom.set(1);
  viewing.set({ ...v, index: (v.index + by + v.shots.length) % v.shots.length });
}
const zoomBy = (factor: number) => zoom.set(Math.min(ZOOM.max, Math.max(ZOOM.min, zoom() * factor)));

const VIEW = { margin: 48, caption: 28 };
/** 看大图：铺满给的范围，压暗的底，图按范围放下（不放大），点底或 Esc 关，←/→ 换一张，滚轮或捏合缩放。 */
export function ImageViewer(p: { x: number; y: number; w: number; h: number }) {
  const ref = part("ImageViewer", "看大图");
  const v = () => viewing()!;
  const shot = () => v().shots[v().index]!;
  return (
    <View
      ref={ref}
      testID="viewer"
      role="dialog"
      accessibilityLabel="看大图"
      onPress={closeViewer}
      onWheel={(e) => zoomBy(Math.exp(-e.delta.y * (e.deltaMode === "lines" ? ZOOM.notch : ZOOM.wheel)))}
      onPinch={(e) => zoomBy(1 + e.delta)}
      style={{ position: "absolute", left: p.x, top: p.y, width: p.w, height: p.h, backgroundColor: SCRIM, alignItems: "center", justifyContent: "center", gap: SP.s12 }}
    >
      {/* 点图不关：图自己接住这一下 */}
      <View testID="viewer-image" onPress={() => {}} style={{ ...ease(), transform: `scale(${zoom()})`, cursor: "zoom-in" }}>
        <Image
          src={imageURL(v().path + "/" + shot())}
          style={{ width: p.w - 2 * VIEW.margin, height: p.h - 2 * VIEW.margin - VIEW.caption, objectFit: "contain" }}
        />
      </View>
      <View style={{ ...paper(R.pill), flexDirection: "row", alignItems: "center", gap: SP.s8, height: VIEW.caption, paddingHorizontal: SP.s12 }}>
        <Text testID="viewer-caption" style={{ fontFamily: F.ui, fontSize: T.caption, color: C.ink, fontVariant: ["tabular-nums"], numberOfLines: 1 }}>
          {`${pictureName(shot())} · ${v().index + 1}/${v().shots.length}`}
        </Text>
        <Text style={{ fontFamily: F.ui, fontSize: T.meta, color: C.meta, numberOfLines: 1 }}>
          {v().shots.length > 1 ? "←/→ 换一张 · 滚轮缩放 · Esc 关" : "滚轮缩放 · Esc 关"}
        </Text>
      </View>
    </View>
  );
}

// 面板与审阅下拉的看图：一扇盖住把手所在屏幕可见区的窗口，开着时拿键盘（不激活 Mark），失焦即关
export function ViewerWindow() {
  const area = () => screenAt(screens(), center(dock().rect)).visible;
  const open = () => viewing()?.host === "window";
  effect(() => {
    if (!open()) return;
    const a = untracked(area);
    const w = Window.get("viewer");
    w?.setBounds({ origin: { x: a.x, y: a.y }, size: { width: a.w, height: a.h } });
    w?.focus();
  });
  const a = area();
  return (
    <Window
      id="viewer"
      kind="popup"
      title="Mark 看图"
      frame="none"
      transparent
      shadow={false}
      level="aboveDock"
      workspaces="all"
      activate={false}
      focusable
      open={open()}
      onOpenChange={(e) => {
        if (!e.open && open()) closeViewer();
      }}
      closeOnBlur={false}
      closeOnEscape={false}
      onFocusChange={(e) => {
        if (!e.focused && open()) viewing.set(null);
      }}
      defaultPosition={{ x: a.x, y: a.y }}
      defaultSize={{ width: a.w, height: a.h }}
    >
      {open() ? <ImageViewer x={0} y={0} w={area().w} h={area().h} /> : null}
    </Window>
  );
}

// ============================================================================
//  一排缩略图
// ============================================================================

// 刚去掉的那张：时限内在这一排末尾给「撤销」
const undoable = signal<{ key: string; k: number; run: () => void } | null>(null);
let undoTimer: ReturnType<typeof setTimeout> | undefined;
function offerUndo(u: { key: string; k: number; run: () => void }) {
  clearTimeout(undoTimer);
  undoable.set(u);
  undoTimer = setTimeout(() => undoable() === u && undoable.set(null), M.toast);
}

/** 这条刚去掉一张图、还能撤销：缩略图那一排还留着（给撤销）。 */
export const hasUndo = (path: string, n: number) => undoable()?.key === `${path}#${n}`;

export type AttachmentsProps = {
  path: string;
  n: number;
  shots: readonly string[]; // 这条的图（只取粘贴的）
  host: Viewing["host"];
  from?: string;
  // 正在写的说明：去掉图时一并去掉它的指代，撤销时放回
  text?: { get(): string; set(value: string): void };
  onRemoved?: (shot: string) => void;
  onRestored?: (shot: string) => void;
};
export function Attachments(p: AttachmentsProps) {
  const ref = part("Attachments", "粘贴的图");
  const key = `${p.path}#${p.n}`;
  const list = () => pastedOf(p.shots);
  const over = signal<string | null>(null);
  const remove = (shot: string) => {
    const k = imageNo(shot);
    const before = p.text?.get();
    if (p.text && before !== undefined) p.text.set(dropToken(before, k));
    p.onRemoved?.(shot);
    const undo = removePasted(p.path, p.n, shot);
    offerUndo({
      key,
      k,
      run: () => {
        undo();
        if (p.text && before !== undefined) p.text.set(before);
        p.onRestored?.(shot);
        undoable.set(null);
      },
    });
  };
  const view = (index: number) => openViewer({ path: p.path, shots: list().map((i) => i.shot), index, host: p.host, from: p.from });
  return (
    <View ref={ref} testID={`images-${p.n}`} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: SP.s8 }}>
      {list().map((img, index) => (
        <View
          testID={`image-${p.n}-${img.k}`}
          role="button"
          accessibilityLabel={`图片 #${img.k}，点开看大图`}
          onPress={() => view(index)}
          onMouseEnter={() => over.set(img.shot)}
          onMouseLeave={() => over() === img.shot && over.set(null)}
          style={{ width: Z.thumb, height: Z.thumb, cursor: "zoom-in" }}
        >
          <Image
            src={imageURL(p.path + "/" + img.shot)}
            style={{ width: Z.thumb, height: Z.thumb, objectFit: "cover", borderRadius: R.button, borderWidth: 1, borderColor: C.line, backgroundColor: C.band }}
          />
          <View
            style={{ position: "absolute", left: SP.s4, bottom: SP.s4, paddingHorizontal: SP.s4, borderRadius: R.xs, backgroundColor: alpha(C.paper, 0.9), pointerEvents: "none" }}
          >
            <Text style={{ fontFamily: F.ui, fontSize: T.meta, color: C.ink, fontVariant: ["tabular-nums"], numberOfLines: 1 }}>{`#${img.k}`}</Text>
          </View>
          {over() === img.shot ? (
            <View
              testID={`unimage-${p.n}-${img.k}`}
              role="button"
              accessibilityLabel={`去掉图片 #${img.k}`}
              onPress={() => remove(img.shot)}
              style={{
                position: "absolute",
                right: -SP.s4,
                top: -SP.s4,
                width: Z.badge + SP.s2,
                height: Z.badge + SP.s2,
                borderRadius: R.pill,
                backgroundColor: C.paper,
                borderWidth: 1,
                borderColor: C.lineStrong,
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
              hoverStyle={{ borderColor: C.danger }}
            >
              <Text style={{ fontFamily: F.ui, color: C.sub, fontSize: T.caption, lineHeight: T.caption }}>×</Text>
            </View>
          ) : null}
        </View>
      ))}
      {undoable()?.key === key ? (
        <View
          testID="image-undo"
          role="button"
          accessibilityLabel={`撤销去掉图片 #${undoable()!.k}`}
          onPress={() => undoable()?.run()}
          style={{ flexDirection: "row", alignItems: "center", gap: SP.s4, height: Z.controlSm, paddingHorizontal: SP.s8, borderRadius: R.pill, backgroundColor: C.band, cursor: "pointer" }}
          hoverStyle={{ backgroundColor: C.hover }}
        >
          <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.sub, numberOfLines: 1 }}>{`去掉了 #${undoable()!.k}`}</Text>
          <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.mark, numberOfLines: 1 }}>撤销</Text>
        </View>
      ) : null}
    </View>
  );
}
