/**
 * [INPUT]: 依赖 snip 的取色器状态与动作（picker、pickHsv、pickHex），ink 的 hexOf（色相、饱和、明度 → #rrggbb），
 *           design 的颜色、INK.picker 尺寸、字号与 alpha，geometry 的 clamp，NSH 的 Canvas、Text、View、signal 与 nsh/base 的 Input。
 * [OUTPUT]: 提供 ColorPicker（截图二级菜单里的自选颜色）与 PICKER_H（它的高度，菜单按它预留位置）。
 * [POS]: 截图标注的取色器，Mark 自己画，不用系统的颜色面板。上面一块色块（横是饱和、竖是明度），下面一条色相，
 *        再下面是选中的颜色与十六进制框（回车用上，认不得标红）。拖动时这个工具的颜色实时跟着变；判断都在 snip.ts。
 *        画色块用的白与黑由 hexOf 算出，和导出时写进图里的颜色是同一套算法。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { Canvas, signal, View, type CanvasRenderingContext2D } from "nsh";
import { Input } from "nsh/base";
import { alpha, C, F, INK, R, SP, T } from "./design";
import { clamp } from "./geometry";
import { hexOf, type Hsv } from "./ink";
import { picker, pickHex, pickHsv } from "./snip";

const SQ = INK.picker.square;
const HUE = INK.picker.hue;
const RING = INK.picker.ring;
// 一行的高（与菜单里的色块一样高）
export const PICKER_ROW = 22;
export const PICKER_H = SQ + HUE + PICKER_ROW + 2 * SP.s8;

const WHITE = hexOf({ h: 0, s: 0, v: 1 });
const BLACK = hexOf({ h: 0, s: 0, v: 0 });
type Touch = { locationX: number; locationY: number };

export function ColorPicker(p: { w: number }) {
  // 收起的那一下 picker 已是空的：用最后一次的值画完
  let last: Hsv = picker() ?? { h: 0, s: 0, v: 0 };
  const c = () => (last = picker() ?? last);
  const typed = signal<string | null>(null);
  const bad = signal(false);
  const along = (e: Touch, w: number, h: number) => ({ x: clamp(e.locationX / w, 0, 1), y: clamp(e.locationY / h, 0, 1) });
  const drag = (next: (q: { x: number; y: number }) => Hsv, h: number) => (e: Touch) => {
    typed.set(null);
    bad.set(false);
    pickHsv(next(along(e, p.w, h)));
  };
  const onSquare = drag((q) => ({ h: c().h, s: q.x, v: 1 - q.y }), SQ);
  const onHue = drag((q) => ({ ...c(), h: q.x * 360 }), HUE);
  const submit = () => {
    const text = typed();
    if (text === null) return pickHex(hexOf(c()));
    if (!pickHex(text)) bad.set(true);
  };
  return (
    <View testID="snip-picker" style={{ gap: SP.s8 }}>
      <View testID="snip-sv" accessibilityLabel="饱和与明度" onTouchStart={onSquare} onTouchMove={onSquare} style={{ width: p.w, height: SQ, cursor: "crosshair" }}>
        <Canvas
          style={{ width: p.w, height: SQ, borderRadius: R.xs, pointerEvents: "none" }}
          draw={(cx) => {
            const k = c();
            cx.fillStyle = hexOf({ h: k.h, s: 1, v: 1 });
            cx.fillRect(0, 0, p.w, SQ);
            const across = cx.createLinearGradient(0, 0, p.w, 0);
            across.addColorStop(0, WHITE);
            across.addColorStop(1, alpha(WHITE, 0));
            cx.fillStyle = across;
            cx.fillRect(0, 0, p.w, SQ);
            const down = cx.createLinearGradient(0, 0, 0, SQ);
            down.addColorStop(0, alpha(BLACK, 0));
            down.addColorStop(1, BLACK);
            cx.fillStyle = down;
            cx.fillRect(0, 0, p.w, SQ);
            ring(cx, k.s * p.w, (1 - k.v) * SQ);
          }}
        />
      </View>
      <View testID="snip-hue" accessibilityLabel="色相" onTouchStart={onHue} onTouchMove={onHue} style={{ width: p.w, height: HUE, cursor: "pointer" }}>
        <Canvas
          style={{ width: p.w, height: HUE, borderRadius: R.pill, pointerEvents: "none" }}
          draw={(cx) => {
            const g = cx.createLinearGradient(0, 0, p.w, 0);
            for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, hexOf({ h: i * 60, s: 1, v: 1 }));
            cx.fillStyle = g;
            cx.fillRect(0, 0, p.w, HUE);
            ring(cx, clamp((c().h / 360) * p.w, HUE / 2, p.w - HUE / 2), HUE / 2);
          }}
        />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s8, height: PICKER_ROW }}>
        <View
          testID="snip-picked"
          accessibilityLabel={hexOf(c())}
          style={{ width: PICKER_ROW, height: PICKER_ROW, borderRadius: R.pill, backgroundColor: hexOf(c()), borderWidth: 1, borderColor: C.line }}
        />
        <Input
          testID="snip-hex"
          accessibilityLabel={bad() ? "颜色值：认不得，要 6 位十六进制，如 3a7bd5" : "颜色值：十六进制，回车用上"}
          value={typed() ?? hexOf(c())}
          onChange={(e) => {
            typed.set(e.value);
            bad.set(false);
          }}
          onSubmit={submit}
          style={{
            flex: 1,
            height: PICKER_ROW,
            paddingHorizontal: SP.s4,
            fontFamily: F.ui,
            fontSize: T.meta,
            color: C.ink,
            backgroundColor: C.raised,
            borderRadius: R.xs,
            borderWidth: 1,
            borderColor: bad() ? C.danger : C.line,
          }}
        />
      </View>
    </View>
  );
}

// 拖动处的圈：白圈外再描一道淡墨，在浅色与深色上都看得见
function ring(cx: CanvasRenderingContext2D, x: number, y: number) {
  cx.beginPath();
  cx.arc(x, y, RING / 2, 0, 2 * Math.PI);
  cx.lineWidth = 2;
  cx.strokeStyle = C.inverse;
  cx.stroke();
  cx.beginPath();
  cx.arc(x, y, RING / 2 + 1.5, 0, 2 * Math.PI);
  cx.lineWidth = 1;
  cx.strokeStyle = alpha(C.strong, 0.35);
  cx.stroke();
}
