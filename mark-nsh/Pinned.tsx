/**
 * [INPUT]: 依赖 pin 的钉图状态与动作、design 的颜色、纸面、组件与 M.instant（要键盘的间隔）、system 的 os()（指针）与 osAsync()（拿键盘），NSH 的 Image、Text、View、computed、effect、untracked
 *           与 nsh/desktop 的 Window。
 * [OUTPUT]: 提供 PinWindows（每张钉图一扇无边框、浮在最上面的窗，带系统阴影）与 PinMenuWindow（右键菜单，Mark 自己画的，不用系统菜单；层级比钉图高一级，不会被钉图挡住），PinView（一张钉图的内容，预览铺用）。
 * [POS]: 钉图的界面，判断都在 pin.ts。新钉的图先拿着键盘；拖动挪位置，贴着边或角拖改大小（保持比例，光标换成改大小）；滚轮或捏合绕指针缩放，露一下百分比；⌥ 加滚轮改透明度；双击或 Esc 关；⌘C 复制；⌘0 回到 100%（键在 Mark.tsx 绑）。
 *        钉图与截图层一样是不激活应用的面板：按下时请系统层把它定为键盘窗口，前台仍是原应用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { imageURL } from "./imagePath";
import { computed, effect, Image, signal, Text, untracked, View } from "nsh";
import { Window } from "nsh/desktop";
import { C, F, Icon, M, paper, R, SP, T, Z, type Glyph } from "./design";
import { clampRect, screenAt } from "./geometry";
import { screens } from "./dock";
import type { Point, Rect } from "./os";
import {
  closePin,
  copyPin,
  edgeAt,
  resizePin,
  type Edge,
  fadePin,
  focusedPin,
  pinMenu,
  pinRect,
  pins,
  resetPin,
  saveAsPin,
  savePin,
  zoomPin,
  zoomShown,
  movePin,
  type Pin,
} from "./pin";
import { os, osAsync } from "./system";

const WHEEL = { points: 0.004, line: 1.1 }; // 触控板每 pt 缩放多少（指数），鼠标滚轮一格 ×1.1
const FADE_STEP = 0.05;
const MENU = { w: 168, row: 28 };

// 一张钉图的内容：图、细边（拿着键盘时朱红）、缩放后露一下比例
// 让这张钉图拿键盘（Esc 关、⌘C 复制、⌘0 回到 100%），前台仍是原应用。
// 刚钉的图要等窗口真正出现才当得了键盘窗口：没拿到就隔一会儿再要，至多 KEY.tries 次（与拾取层、截图层同一套）
const KEY = { tries: 12, every: M.instant };
async function takeKeys(id: string) {
  focusedPin.set(id);
  for (let i = 0; i < KEY.tries; i++) {
    const pin = pins().find((x) => x.id === id);
    if (!pin) return;
    Window.get(id)?.focus();
    if (await osAsync().takeKeyboard(pinRect(pin)).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, KEY.every));
  }
}
// 贴着边与角：换成改大小的光标
const EDGE_CURSOR = { n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", ne: "nesw-resize", sw: "nesw-resize", nw: "nwse-resize", se: "nwse-resize" } as const;
export function PinView(p: { pin: Pin }) {
  const id = p.pin.id;
  const pin = () => pins().find((x) => x.id === id) ?? p.pin;
  // 按下时：贴着边就是拖边改大小（edge），否则拖着挪
  let grab: { from: Point; at: Point; edge: Edge | null; rect: Rect } | null = null;
  const near = signal<Edge | null>(null);
  const take = () => void takeKeys(id);
  return (
    <View
      testID={id}
      accessibilityLabel={`钉图 ${Math.round(pin().zoom * 100)}% 透明度 ${Math.round(pin().opacity * 100)}%`}
      style={{ flex: 1, opacity: pin().opacity, borderWidth: 1, borderColor: focusedPin() === id ? C.mark : C.line, cursor: near() ? EDGE_CURSOR[near()!] : "move" }}
      onMouseMove={(e) => {
        const r = pinRect(pin());
        if (!grab) near.set(edgeAt({ x: 0, y: 0, w: r.w, h: r.h }, e.position));
      }}
      onMouseLeave={() => !grab && near.set(null)}
      onTouchStart={() => {
        take();
        pinMenu.set(null);
        const from = os().pointer(),
          rect = pinRect(pin());
        grab = { from, at: pin().at, edge: edgeAt(rect, from), rect };
      }}
      onTouchMove={() => {
        if (!grab) return;
        const now = os().pointer();
        const dx = now.x - grab.from.x,
          dy = now.y - grab.from.y;
        if (grab.edge) resizePin(id, grab.rect, grab.edge, dx, dy);
        else movePin(id, { x: grab.at.x + dx, y: grab.at.y + dy });
      }}
      onTouchEnd={() => (grab = null)}
      onTouchCancel={() => (grab = null)}
      onPress={(e) => {
        if (e.clickCount >= 2) closePin(id);
      }}
      onWheel={(e) => {
        const dy = e.delta.y;
        if (e.modifiers?.alt) return fadePin(id, dy > 0 ? -FADE_STEP : FADE_STEP);
        const factor = e.deltaMode === "lines" ? WHEEL.line ** -Math.sign(dy) : Math.exp(-dy * WHEEL.points);
        zoomPin(id, factor, os().pointer());
      }}
      onPinch={(e) => zoomPin(id, 1 + e.delta, os().pointer())}
      onContextMenu={() => {
        take();
        pinMenu.set({ id, at: os().pointer() });
      }}
    >
      <Image src={imageURL(p.pin.path)} style={{ width: "100%", height: "100%", pointerEvents: "none" }} />
      {zoomShown() === id ? (
        <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
          <View testID={id + "-zoom"} style={{ ...paper(R.pill), height: Z.tip, paddingHorizontal: SP.s8, justifyContent: "center" }}>
            <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.ink }}>{Math.round(pin().zoom * 100) + "%"}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function PinWindow(p: { pin: Pin }) {
  const id = p.pin.id;
  const rect = computed(() => {
    const now = pins().find((x) => x.id === id);
    return now ? pinRect(now) : null;
  });
  // 挪动与缩放：窗口跟着钉图的范围走
  effect(() => {
    const r = rect();
    if (r) untracked(() => Window.get(id)?.setBounds({ origin: { x: r.x, y: r.y }, size: { width: r.w, height: r.h } }));
  });
  const r0 = pinRect(p.pin);
  // 新钉的图先拿着键盘：钉完按 Esc 就关、⌘C 就复制（窗口这一轮才建出来，下一轮再要）
  queueMicrotask(() => void takeKeys(id));
  return (
    <Window
      id={id}
      kind="overlay"
      title="Mark 钉图"
      frame="none"
      transparent
      shadow
      level="floating"
      workspaces="all"
      activate={false}
      focusable
      closeOnBlur={false}
      closeOnEscape={false}
      closeOnPress={false}
      pointerEvents="auto"
      onFocusChange={(e) => (e.focused ? focusedPin.set(id) : focusedPin() === id && focusedPin.set(null))}
      defaultPosition={{ x: r0.x, y: r0.y }}
      defaultSize={{ width: r0.w, height: r0.h }}
    >
      <PinView pin={p.pin} />
    </Window>
  );
}

// 只在钉图增减时重建：挪动、缩放只改那一张的窗口范围
const ids = computed(() => pins().map((p) => p.id).join(" "));
export function PinWindows() {
  return <>{ids() ? ids().split(" ").map((id) => <PinWindow pin={pins().find((p) => p.id === id)!} />) : null}</>;
}

// ---- 右键菜单：Mark 自己画的一小块，点一项即做、即收；Esc、失焦也收 ----
const ITEMS: { id: string; glyph: Glyph; label: string; keys?: string; run: (id: string) => void }[] = [
  { id: "copy", glyph: "copy", label: "复制", keys: "⌘C", run: (id) => void copyPin(id) },
  { id: "save", glyph: "folderInput", label: "存进当前组", run: (id) => void savePin(id) },
  { id: "saveAs", glyph: "download", label: "另存为…", run: (id) => void saveAsPin(id) },
  { id: "reset", glyph: "crop", label: "原始大小", keys: "⌘0", run: resetPin },
  { id: "close", glyph: "close", label: "关掉", keys: "Esc", run: closePin },
];
export const MENU_SIZE = { w: MENU.w, h: ITEMS.length * MENU.row + 2 * SP.s4 + 2 };
export function PinMenu(p: { id: string }) {
  return (
    <View testID="pin-menu" style={{ ...paper(R.button + 2), width: MENU_SIZE.w, height: MENU_SIZE.h, padding: SP.s4 }}>
      {ITEMS.map((item) => (
        <View
          testID={"pin-menu-" + item.id}
          role="menuitem"
          accessibilityLabel={item.label}
          onPress={() => {
            const id = p.id; // 先取下：收起菜单后 p.id 跟着变空
            pinMenu.set(null);
            item.run(id);
          }}
          style={{ height: MENU.row, flexDirection: "row", alignItems: "center", gap: SP.s8, paddingHorizontal: SP.s8, borderRadius: R.xs, cursor: "pointer" }}
          hoverStyle={{ backgroundColor: C.hover }}
        >
          <Icon name={item.glyph} size={Z.iconSm} color={C.sub} />
          <Text style={{ flex: 1, fontFamily: F.ui, fontSize: T.caption, color: C.ink }}>{item.label}</Text>
          {item.keys ? <Text style={{ fontFamily: F.ui, fontSize: T.meta, color: C.meta }}>{item.keys}</Text> : null}
        </View>
      ))}
    </View>
  );
}
const menuAt = (at: Point): Rect => clampRect({ x: at.x, y: at.y, ...MENU_SIZE }, screenAt(screens(), at).visible, SP.s4);
const menuOpen = computed(() => pinMenu()?.id ?? null);
export function PinMenuWindow() {
  return (
    <>
      {menuOpen() ? (
        <Window
          id="pin-menu-window"
          kind="popup"
          title="Mark"
          frame="none"
          transparent
          shadow={false}
          level="aboveDock"
          workspaces="all"
          activate={false}
          focusable
          closeOnBlur
          closeOnEscape
          onOpenChange={(e) => !e.open && pinMenu.set(null)}
          defaultPosition={{ x: menuAt(pinMenu()!.at).x, y: menuAt(pinMenu()!.at).y }}
          defaultSize={{ width: MENU_SIZE.w, height: MENU_SIZE.h }}
        >
          <PinMenu id={menuOpen()!} />
        </Window>
      ) : null}
    </>
  );
}
