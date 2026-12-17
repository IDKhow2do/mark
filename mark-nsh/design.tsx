/**
 * [INPUT]: 依赖 ../design/tokens.json 的通用设计变量、NSH 的 Image / Text / View / createMotion / createAnimatedValue / signal / cleanup / effect / platform / reduceMotion，
 *           icons/ 下的 Lucide 线性图标。
 * [OUTPUT]: 提供变量：C（颜色）、F（字族）、T（字号）、R（圆角）、S（阴影）、SP（间距）、Z（控件尺寸）、M（时长与比例，含拾取高亮的 dwell 与 slop、换粒度后层级的 crumb、按住说话的 talkHold）、
 *           SPRING（四种弹簧，hover 给拾取高亮）、STATE（交互状态：静止、悬停、按下、开、强开、焦点、禁用）、alpha、VEIL、SCRIM（看大图的压暗层）、INK（截图标注的十二色、四档粗细、马赛克格子、最近颜色的个数与压暗）；
 *           材质：paper（纸面）、glass（玻璃珠，只给把手）、material；动效：ease、springy、layoutSpring、glide（框在目标间滑过去）、enter、inkCaret（自己画的墨线光标，与 Looper 输入框同一套手感）、sendPop（有字可记时记下键弹一下）；
 *           组件：Icon、ToolButton、Toggle、Switch（滑块开关）、Segment（几选一的分段）、Keycap（键帽：快捷键的显示与录制框）、Group、Separator、Tip、Notice（提醒条）、Badge（一行等宽数字，超过 99 写 99+，字多了横向变长；badgeText / badgeWidth）、CountBadge、Button、Label、Dot（提醒小点：有新版本）。
 * [POS]: Mark 唯一的视觉入口。数值全部取自设计变量；朱红 action-mark 只给批注标记。
 *        其他文件只用这里的变量与组件，不写颜色、时长、阴影（probes/mark-tokens.mjs 守着）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { cleanup, createAnimatedValue, createMotion, effect, Image, platform, reduceMotion, signal, Text, View, type Bounds, type JSX, type KeyEvent, type Motion, type MotionChannel, type ViewRef } from "nsh";
import tokens from "../design/tokens.json";
import check from "./icons/check.svg";
import chevronDown from "./icons/chevron-down.svg";
import back from "./icons/chevron-left.svg";
import next from "./icons/chevron-right.svg";
import copy from "./icons/copy.svg";
import folder from "./icons/folder-closed.svg";
import folderOpen from "./icons/folder-open.svg";
import folderPlus from "./icons/folder-plus.svg";
import history from "./icons/history.svg";
import image from "./icons/image.svg";
import point from "./icons/locate.svg";
import mic from "./icons/mic.svg";
import pen from "./icons/pen-tool.svg";
import rename from "./icons/pencil.svg";
import plus from "./icons/plus.svg";
import area from "./icons/scan.svg";
import send from "./icons/send.svg";
import gear from "./icons/settings.svg";
import element from "./icons/square-dashed-mouse-pointer.svg";
import trash from "./icons/trash-2.svg";
import text from "./icons/type.svg";
import undo from "./icons/undo-2.svg";
import crop from "./icons/crop.svg";
import square from "./icons/square.svg";
import arrow from "./icons/arrow-up-right.svg";
import penLine from "./icons/pen-line.svg";
import marker from "./icons/highlighter.svg";
import numbered from "./icons/list-ordered.svg";
import mosaic from "./icons/grid-3x3.svg";
import redo from "./icons/redo-2.svg";
import pinIcon from "./icons/pin.svg";
import download from "./icons/download.svg";
import folderInput from "./icons/folder-input.svg";
import close from "./icons/x.svg";
import circle from "./icons/circle.svg";
import squircle from "./icons/squircle.svg";
import slash from "./icons/slash.svg";
import eraser from "./icons/eraser.svg";
import bucket from "./icons/paint-bucket.svg";
import droplet from "./icons/droplet.svg";

const glyphs = {
  check, chevronDown, back, next, copy, folder, folderOpen, folderPlus, history, image, mic, point, pen, rename, plus, area, send, element, trash, text, undo, gear,
  crop, square, arrow, penLine, marker, numbered, mosaic, redo, pin: pinIcon, download, folderInput, close,
  circle, squircle, slash, eraser, bucket, droplet,
};
export type Glyph = keyof typeof glyphs;

// ---- 设计变量 ----
const v = <G extends keyof typeof tokens>(group: G, name: keyof (typeof tokens)[G]) =>
  ((tokens[group] as unknown as Record<string, { $value: string }>)[name as string]!).$value;
const px = (s: string) => parseFloat(s);
const ms = (s: string) => parseFloat(s);
const bezier = (s: string) => s.match(/[\d.]+/g)!.map(Number) as [number, number, number, number];
// 把 #rrggbb 调成带透明度：同一朱红在不同场合只改浓淡
export const alpha = (hex: string, a: number) =>
  `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;

export const C = {
  paper: v("surface", "surface-canvas"),
  frame: v("surface", "surface-frame"),
  raised: v("surface", "surface-raised"),
  band: v("surface", "surface-band"),
  hover: v("surface", "surface-hover"),
  pressed: v("surface", "surface-pressed"),
  onFill: v("surface", "surface-on"),
  strong: v("text", "text-strong"),
  ink: v("text", "text-primary"),
  sub: v("text", "text-secondary"),
  meta: v("text", "text-tertiary"),
  faint: v("text", "text-disabled"),
  inverse: v("text", "text-inverse"),
  line: v("border", "border-default"),
  lineStrong: v("border", "border-strong"),
  focus: v("border", "border-focus"),
  danger: v("action", "action-danger"),
  mark: v("action", "action-mark"),
  markHover: v("action", "action-mark-hover"),
  warnBg: v("tone", "tone-warning-bg"),
  warn: v("tone", "tone-warning-fg"),
  success: v("tone", "tone-success-fg"),
  transparent: "transparent",
};
// 选取时整屏极淡的一层：既提示「正在选」，也让透明窗口接得住点击
export const VEIL = alpha(C.strong, 0.035);
// 看大图时盖在后面的一层：压暗到看得清图，又看得出底下是什么
export const SCRIM = alpha(C.strong, 0.62);
// 截图标注：十二种颜色取自设计变量（两行六个：暖色到冷色，再是灰、墨、白），粗细四档（线宽、文字字号、编号圆半径、马赛克格子，pt），
// 荧光笔是线宽的几倍、多透；选区外压暗；选区边框与把手；最近用过的颜色至多记几个
export const INK = {
  colors: [
    C.mark,
    v("tone", "tone-danger-fg"),
    v("tone", "tone-brand-dot"),
    v("tone", "tone-warning-dot"),
    v("tone", "tone-success-dot"),
    v("tone", "tone-success-fg"),
    v("tone", "tone-info-dot"),
    v("action", "brand-violet"),
    v("action", "brand-sepia"),
    v("tone", "tone-neutral-dot"),
    C.strong,
    C.inverse,
  ],
  widths: [2, 4, 6, 9],
  text: [14, 18, 24, 32],
  badge: [10, 13, 16, 20],
  cells: [6, 9, 13, 18],
  recent: 5,
  // 自选颜色的取色器：色块（饱和 × 明度）高、色相条高、拖动处的圈
  picker: { square: 96, hue: 12, ring: 10 },
  marker: 4,
  markerAlpha: 0.4,
  dim: alpha(C.strong, 0.45),
  // 截图层的接点击层：透明窗口里全透明的地方接不住点击（冻结的画面到之前、选区里），几乎看不出
  catch: alpha(C.strong, 0.01),
  handle: 8,
};

// 字族：界面统一等宽（设计变量），Windows 补上自带的等宽与中文字体
const winFallback = platform.os === "windows" ? ', "Cascadia Mono", Consolas, "Microsoft YaHei UI"' : "";
export const F = {
  ui: v("font", "font-ui") + winFallback,
  prose: v("font", "font-prose") + winFallback,
};
export const T = {
  meta: px(v("type", "text-meta")),
  caption: px(v("type", "text-caption")),
  sm: px(v("type", "text-sm")),
  base: px(v("type", "text-base")),
  lg: px(v("type", "text-lg")),
  medium: v("type", "weight-medium") as "500",
  semibold: v("type", "weight-semibold") as "600",
};
export const R = {
  xs: px(v("radius", "radius-xs")),
  button: px(v("radius", "radius-button")),
  input: px(v("radius", "radius-input")),
  card: px(v("radius", "radius-card")),
  dialog: px(v("radius", "radius-dialog")),
  pill: px(v("radius", "radius-pill")),
  dot: 1, // 抓手小点、粒度小格这类 2pt 的点：只圆一点
};
export const S = {
  layered: v("shadow", "shadow-layered"),
  dialog: v("shadow", "shadow-dialog"),
  glass: v("shadow", "shadow-glass"),
};
export const SP = {
  s2: px(v("space", "space-2")),
  s4: px(v("space", "space-4")),
  s8: px(v("space", "space-8")),
  s12: px(v("space", "space-12")),
  s16: px(v("space", "space-16")),
  s20: px(v("space", "space-20")),
};
// 控件尺寸：把手的按钮与图标都从这里取
export const Z = { control: 30, controlSm: 24, icon: 17, iconSm: 14, badge: 16, tip: 24, thumb: 56, dot: 6 };

export const M = {
  instant: ms(v("motion", "duration-instant")),
  fast: ms(v("motion", "duration-fast")),
  base: ms(v("motion", "duration-base")),
  linger: ms(v("motion", "duration-linger")),
  tip: ms(v("motion", "duration-tooltip")),
  confirm: ms(v("motion", "duration-confirm")),
  land: ms(v("motion", "duration-land")),
  toast: ms(v("motion", "duration-toast")),
  dwell: ms(v("motion", "duration-hover-dwell")), // 拾取高亮换元素前要停留的时长
  crumb: ms(v("motion", "duration-crumb")), // 换粒度后小签上的层级停留多久
  slop: px(v("motion", "state-hover-slop")), // 拾取高亮的热区外扩，也是「进得够深」的距离
  talkHold: ms(v("motion", "duration-talk-hold")), // 按住说话：⌃ 单独按住这么久才开始听
  double: 400, // 双击：两下之间至多隔这么久（截图里选区上连点两下即复制）
  magnet: px(v("motion", "state-dock-magnet")), // 把手的磁吸距离：离桌面外沿不到它就被吸过去
  // 把手里笔与抓手换边的一跳（皮克斯式：预备压扁、沿弧跳过去、空中拉长、落地压扁回弹）与展开朝向的滞后
  hop: {
    anticipate: ms(v("motion", "duration-hop-anticipate")),
    lag: ms(v("motion", "duration-hop-lag")),
    arc: px(v("motion", "state-hop-arc")),
    squash: Number(v("motion", "state-hop-squash")),
    stretch: Number(v("motion", "state-hop-stretch")),
    hysteresis: px(v("motion", "state-hop-hysteresis")),
  },
  easeOut: bezier(v("motion", "ease-out")),
  spring: bezier(v("motion", "ease-spring")),
  lift: px(v("motion", "state-hover-lift")),
  press: Number(v("motion", "state-press-scale")),
  pulse: Number(v("motion", "state-pulse-scale")),
  stretch: Number(v("motion", "state-stretch-max")),
  squash: Number(v("motion", "state-squash")),
};

// 弹簧：设计变量写成 NSH 的 spring(刚度, 阻尼, 质量)，这里拆成 createMotion / LayoutAnimation 要的三个数，css 原样给过渡
type Spring = { stiffness: number; damping: number; mass: number; css: `spring(${string})` };
function spring(s: string): Spring {
  const [stiffness, damping, mass] = s.match(/[\d.]+/g)!.map(Number) as [number, number, number];
  return { stiffness, damping, mass, css: s as Spring["css"] };
}
export const SPRING = {
  snappy: spring(v("motion", "spring-snappy")), // 悬停与按下
  soft: spring(v("motion", "spring-soft")), // 展开与收起
  squish: spring(v("motion", "spring-squish")), // 把手的弹性，只给把手
  hover: spring(v("motion", "spring-hover")), // 拾取高亮在元素间滑动：临界阻尼，可中途改道
  hop: spring(v("motion", "spring-hop")), // 把手里笔与抓手换边的一跳：落地至多回弹一次
};
export type SpringName = keyof typeof SPRING;
export const physics = (name: SpringName) => {
  const { stiffness, damping, mass } = SPRING[name];
  return { stiffness, damping, mass };
};

// ---- 交互状态：每种状态的底色、字色、缩放与位移。控件只按状态取，不自己配色 ----
export type Look = { surface: string; ink: string; scale: number; y: number };
export const STATE = {
  rest: { surface: C.transparent, ink: C.sub, scale: 1, y: 0 },
  hover: { surface: C.hover, ink: C.ink, scale: 1, y: -M.lift },
  pressed: { surface: C.pressed, ink: C.ink, scale: M.press, y: 0 },
  on: { surface: C.onFill, ink: C.mark, scale: 1, y: 0 }, // 开着的开关：淡朱红
  strong: { surface: C.mark, ink: C.inverse, scale: 1, y: 0 }, // 主操作开着（正在批注）：朱红实底
  strongHover: { surface: C.markHover, ink: C.inverse, scale: 1, y: -M.lift },
  disabled: { surface: C.transparent, ink: C.faint, scale: 1, y: 0 },
  focus: { ring: C.focus, width: 2, offset: 1 },
} as const;

// 浮层纸面：暖白、发丝线、柔影，背后是系统材质（macOS NSVisualEffectView / Windows 11 模糊）
export const paper = (radius: number, shadow = S.layered) => ({
  backgroundColor: alpha(C.paper, 0.96),
  borderWidth: 1,
  borderColor: C.line,
  borderRadius: radius,
  boxShadow: shadow,
});
// 玻璃珠：纸面略透、顶光渐变、上沿白色内高光。只给把手；不做真折射（那要持续截屏）
export const glass = (radius: number) => ({
  backgroundColor: alpha(C.paper, 0.9),
  backgroundImage: v("surface", "glass-highlight"),
  borderWidth: 1,
  borderColor: C.line,
  borderRadius: radius,
  boxShadow: S.glass,
});
export const material = {
  macos: { backdrop: { material: "popover", blending: "behindWindow", state: "active" } },
  windows: { backdrop: { material: "blur" } },
} as const;

// 悬停与按下的反馈：只动颜色与缩放，不超过 150ms
export const ease = () => ({
  transitionDuration: reduceMotion() ? 0 : M.fast,
  transitionProperty: "all" as const,
  transitionTimingFunction: "ease-out" as const,
});
// 弹簧过渡：状态样式（悬停、按下）之间按弹簧走。减少动效时只做一次极短的颜色与透明度变化，不位移
export function springy(name: SpringName = "snappy") {
  if (reduceMotion())
    return { transitionProperty: "opacity, colors", transitionDuration: M.instant, transitionTimingFunction: "linear" as const };
  return { transitionProperty: "all", transitionTimingFunction: SPRING[name].css };
}
// 布局弹簧：给 LayoutAnimation.configureNext，下一次提交里移动或变大小的框按弹簧走，新出现的淡入。减少动效时为 null（直接到位）
export function layoutSpring(name: SpringName = "soft") {
  if (reduceMotion()) return null;
  return {
    duration: M.fast,
    update: { type: "spring" as const, ...physics(name) },
    create: { type: "easeOut" as const, property: "opacity" as const, duration: M.fast },
    delete: { type: "easeOut" as const, property: "opacity" as const, duration: M.instant },
  };
}
// 滑过去：一组原生动画值按 spring-hover 弹簧走到 to（临界阻尼不过冲，中途改道接着当下的位置与速度，不跳也不重来）；
// jump 或减少动效时直接到位。拾取的高亮框与截图里悬停吸附的框共用
export function glide(m: Motion, to: { [K in MotionChannel]?: number }, jump = false) {
  if (jump || reduceMotion()) {
    for (const [k, v] of Object.entries(to)) m[k as MotionChannel].set(v);
    return;
  }
  const ends = Object.fromEntries(Object.entries(to).map(([k, v]) => [k, [v, v]]));
  void m.play({ keyframes: ends, spring: physics("hover") });
}
// 打字的手感（与 Looper 输入框同一套：stem-kernel looper/app/typing.tsx）：笔尖快、拖尾慢的两根弹簧，落点一顿，停手才呼吸
const CARET = {
  nib: { stiffness: 900, damping: 52 }, // 笔尖：快，几乎不过冲
  tail: { stiffness: 240, damping: 28 }, // 拖尾：慢，两者之间那一段就是那抹淡墨
  tailInk: 0.12, // 拖尾的浓淡
  beat: { keyframes: [1, 1.16, 1], ms: 150 }, // 每敲一个字纵向一顿
  rest: 520, // 停手多久开始呼吸
  breath: { keyframes: [1, 1, 0.1, 1], ms: 1150 }, // 呼吸一次
  pop: { keyframes: [1, 1.22, 0.94, 1], ms: 380 }, // 有字可记时记下键弹一下
};
// 自己画的光标：输入框 caret={false} 藏起系统光标，onCaretMove 把位置交给 move，view 叠在输入框上（同一个定位框）。
// 每敲一下顺着弹簧滑到下一个字后面，身后拖一抹淡墨转眼收进笔尖；落点轻轻一顿；敲着时不闪，停手后慢慢呼吸。
// 换行、第一次落下、减少动效时直接落位，不拖
export function inkCaret(color: string) {
  const x = createAnimatedValue(0);
  const y = createAnimatedValue(0);
  const tail = createAnimatedValue(0);
  const beat = createAnimatedValue(1);
  const breath = createAnimatedValue(1);
  const height = signal(0);
  const on = signal(false);
  let placed = false;
  let lastX = 0;
  let lastY = 0;
  let rest: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(rest));
  const wake = () => {
    void breath.stop();
    breath.set(1);
    clearTimeout(rest);
    rest = setTimeout(
      () => void breath.keyframes(CARET.breath.keyframes, { duration: CARET.breath.ms, iterations: "infinite", easing: "easeInOut" }),
      CARET.rest,
    );
  };
  return {
    move(b: Bounds) {
      if (!b.size.height) return;
      const nx = b.origin.x;
      const ny = b.origin.y;
      height.set(b.size.height);
      if (!placed || reduceMotion() || Math.abs(ny - lastY) > 1) {
        x.set(nx);
        tail.set(nx);
        y.set(ny);
      } else if (nx !== lastX) {
        void x.spring(nx, CARET.nib);
        void tail.spring(nx, CARET.tail);
        if (nx > lastX && !reduceMotion()) void beat.keyframes(CARET.beat.keyframes, { duration: CARET.beat.ms, easing: "easeOut" });
      }
      placed = true;
      lastX = nx;
      lastY = ny;
      wake();
    },
    focus: () => (on.set(true), wake()),
    blur: () => (on.set(false), clearTimeout(rest)),
    view: (
      <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none", opacity: on() && height() ? 1 : 0 }}>
        {/* 拖尾：从拖尾点量到笔尖，横向拉成那么长 */}
        <View
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: 1,
            height: height(),
            borderRadius: 2,
            backgroundColor: color,
            opacity: CARET.tailInk,
            transformOrigin: "0% 50%",
            transform: [{ translateX: tail }, { translateY: y }, { scaleX: x.sub(tail) }],
          }}
        />
        <View style={{ position: "absolute", left: 0, top: 0, transform: [{ translateX: x }, { translateY: y }] }}>
          <View testID="ink-caret" style={{ width: 2, height: height(), borderRadius: 1, backgroundColor: color, opacity: breath, transform: [{ scaleY: beat }] }} />
        </View>
      </View>
    ),
  };
}
// 有字可记时记下键弹一下：typed(之前能不能记, 现在能不能记) 在不能变能时弹；scale 接到按钮外层的 transform
export function sendPop() {
  const scale = createAnimatedValue(1);
  return {
    scale,
    typed(was: boolean, now: boolean) {
      if (!was && now && !reduceMotion()) void scale.keyframes(CARET.pop.keyframes, { duration: CARET.pop.ms, easing: "easeOut" });
    },
  };
}
// 浮层出现：从锚点方向浮出 4pt，解释「它是从这里来的」；150ms 内落定，不挡打字
export function enter(dy = 4, scale = 1) {
  return createMotion({
    enter: { keyframes: { opacity: [0, 1], translateY: [dy, 0], scale: [scale, 1] }, duration: M.fast, easing: M.spring },
  }).style;
}

export function Icon(p: { name: Glyph; size?: number; color?: string }) {
  const size = p.size ?? 16;
  return (
    <Image
      src={glyphs[p.name]}
      style={{ width: size, height: size, tintColor: p.color ?? C.ink, pointerEvents: "none" }}
    />
  );
}

// ---- 工具按钮：全部状态都在这里。round 为把手上的圆钮，默认是面板里的方钮 ----
// on：开着（淡朱红）；strong：主操作开着（朱红实底）；disabled：灰字、不接按压
export type ToolButtonProps = {
  id: string;
  name: Glyph;
  label: string;
  action: () => void;
  on?: boolean;
  strong?: boolean;
  disabled?: boolean;
  round?: boolean;
  size?: number;
  color?: string;
  role?: "button" | "switch";
  nodeRef?: (node: ViewRef) => void;
  onHover?: (inside: boolean) => void;
  tip?: boolean; // 悬停时用系统提示写出 label（没有自绘 Tip 的地方用，比如面板里的行）
  children?: JSX.Element;
};
export function ToolButton(p: ToolButtonProps) {
  const size = () => p.size ?? (p.round ? Z.control : 28);
  const look = (): Look => (p.disabled ? STATE.disabled : p.on ? (p.strong ? STATE.strong : STATE.on) : STATE.rest);
  const hover = (): Look => (p.on ? (p.strong ? STATE.strongHover : { ...STATE.on, y: STATE.hover.y }) : STATE.hover);
  return (
    <View
      ref={p.nodeRef}
      testID={p.id}
      role={p.role ?? "button"}
      accessibilityLabel={p.label}
      tooltip={p.tip ? p.label : undefined}
      accessibilityState={{ disabled: !!p.disabled, ...(p.role === "switch" ? { checked: !!p.on } : {}) }}
      disabled={p.disabled}
      onPress={p.action}
      onMouseEnter={() => p.onHover?.(true)}
      onMouseLeave={() => p.onHover?.(false)}
      style={{
        ...springy("snappy"),
        width: size(),
        height: size(),
        borderRadius: p.round ? R.pill : R.button - 2,
        alignItems: "center",
        justifyContent: "center",
        cursor: p.disabled ? "default" : "pointer",
        backgroundColor: look().surface,
      }}
      hoverStyle={{ backgroundColor: hover().surface, transform: `translateY(${hover().y}px)` }}
      activeStyle={{ backgroundColor: p.on && p.strong ? C.markHover : STATE.pressed.surface, transform: `scale(${STATE.pressed.scale})` }}
      focusVisibleStyle={{ outlineWidth: STATE.focus.width, outlineColor: STATE.focus.ring, outlineOffset: STATE.focus.offset }}
    >
      <Icon name={p.name} size={p.round ? Z.icon : Math.round(size() * 0.56)} color={p.color ?? look().ink} />
      {p.children}
    </View>
  );
}
// 提醒小点：有新东西（比如有新版本）时挂在齿轮右上角或小标题旁。朱红，不接指针
export function Dot(p: { id?: string; corner?: boolean }) {
  return (
    <View
      testID={p.id}
      style={{
        ...(p.corner ? { position: "absolute" as const, top: SP.s2, right: SP.s2 } : {}),
        width: Z.dot,
        height: Z.dot,
        borderRadius: Z.dot / 2,
        backgroundColor: C.mark,
        pointerEvents: "none",
      }}
    />
  );
}

// 开关：开 / 关两态的工具按钮，读屏器读作开关
export const Toggle = (p: Omit<ToolButtonProps, "role" | "strong">) => <ToolButton {...p} role="switch" />;

// 滑块开关：设置里的开 / 关。开时朱红底，滑块按弹簧滑过去
const SWITCH = { w: 34, h: 20, knob: 16 };
export function Switch(p: { id: string; label: string; on: boolean; action: () => void; disabled?: boolean }) {
  const inset = (SWITCH.h - SWITCH.knob) / 2;
  return (
    <View
      testID={p.id}
      role="switch"
      accessibilityLabel={p.label}
      accessibilityState={{ checked: p.on, disabled: !!p.disabled }}
      disabled={p.disabled}
      onPress={p.action}
      style={{
        ...springy("snappy"),
        width: SWITCH.w,
        height: SWITCH.h,
        borderRadius: R.pill,
        backgroundColor: p.disabled ? C.band : p.on ? C.mark : C.pressed,
        cursor: p.disabled ? "default" : "pointer",
      }}
      hoverStyle={{ backgroundColor: p.disabled ? C.band : p.on ? C.markHover : C.lineStrong }}
      focusVisibleStyle={{ outlineWidth: STATE.focus.width, outlineColor: STATE.focus.ring, outlineOffset: STATE.focus.offset }}
    >
      <View
        style={{
          ...springy("snappy"),
          position: "absolute",
          top: inset,
          left: inset,
          width: SWITCH.knob,
          height: SWITCH.knob,
          borderRadius: R.pill,
          backgroundColor: C.paper,
          boxShadow: S.layered,
          transform: `translateX(${p.on ? SWITCH.w - SWITCH.knob - 2 * inset : 0}px)`,
        }}
      />
    </View>
  );
}

// 分段：几个选项选一个，选中的是纸面浮起的一块，其余是凹槽里的字
export function Segment<V extends string>(p: { id: string; options: { value: V; label: string }[]; value: V; onChange: (v: V) => void }) {
  return (
    <View testID={p.id} role="radiogroup" style={{ flexDirection: "row", padding: SP.s2, gap: SP.s2, borderRadius: R.button, backgroundColor: C.band }}>
      {p.options.map((o) => {
        const on = () => o.value === p.value;
        return (
          <View
            testID={`${p.id}-${o.value}`}
            role="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ checked: on() }}
            onPress={() => p.onChange(o.value)}
            style={{
              ...springy("snappy"),
              height: Z.controlSm,
              paddingHorizontal: SP.s12,
              justifyContent: "center",
              borderRadius: R.button - 2,
              backgroundColor: on() ? C.paper : C.transparent,
              boxShadow: on() ? S.layered : "none",
              cursor: "pointer",
            }}
            hoverStyle={{ backgroundColor: on() ? C.paper : C.hover }}
            focusVisibleStyle={{ outlineWidth: STATE.focus.width, outlineColor: STATE.focus.ring, outlineOffset: STATE.focus.offset }}
          >
            <Label size={T.caption} color={on() ? C.strong : C.sub} weight={on() ? T.medium : "400"}>
              {o.label}
            </Label>
          </View>
        );
      })}
    </View>
  );
}

// 键帽：快捷键的显示，也是录制框。录制中描朱红边、底色变淡朱红；error 时描危险色
export function Keycap(p: {
  id: string;
  label: string;
  keys: string;
  recording?: boolean;
  error?: boolean;
  action: () => void;
  onKeyDown?: (e: KeyEvent) => void;
  nodeRef?: (node: ViewRef) => void;
}) {
  return (
    <View
      ref={p.nodeRef}
      testID={p.id}
      role="button"
      accessibilityLabel={p.label}
      accessibilityValue={{ text: p.keys }}
      focusable
      captureKeys={p.recording ? "all" : "none"}
      onKeyDown={p.onKeyDown}
      onPress={p.action}
      style={{
        ...springy("snappy"),
        minWidth: 96,
        height: Z.control - 2,
        paddingHorizontal: SP.s12,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: R.button,
        borderWidth: 1,
        borderColor: p.error ? C.danger : p.recording ? C.mark : C.line,
        backgroundColor: p.recording ? C.onFill : C.raised,
        cursor: "pointer",
      }}
      hoverStyle={{ borderColor: p.error ? C.danger : p.recording ? C.mark : C.lineStrong }}
      focusVisibleStyle={{ outlineWidth: STATE.focus.width, outlineColor: STATE.focus.ring, outlineOffset: STATE.focus.offset }}
    >
      <Text style={{ fontFamily: F.ui, fontSize: T.sm, color: p.recording ? C.mark : C.strong, fontVariant: ["tabular-nums"], numberOfLines: 1 }}>
        {p.recording ? "按下新的组合键…" : p.keys}
      </Text>
    </View>
  );
}

// 分段组：一排紧挨着的工具按钮
export function Group(p: { children: JSX.Element; reverse?: boolean }) {
  return <View style={{ flexDirection: p.reverse ? "row-reverse" : "row", alignItems: "center", gap: SP.s2 }}>{p.children}</View>;
}

// 分隔线：一道发丝线
export function Separator(p: { vertical?: boolean; inset?: number; length?: number }) {
  return p.vertical ? (
    <View
      style={{
        width: 1,
        ...(p.length ? { height: p.length } : { alignSelf: "stretch", marginVertical: p.inset ?? 10 }),
        marginHorizontal: p.length ? (p.inset ?? 0) : 0,
        backgroundColor: C.line,
        pointerEvents: "none",
      }}
    />
  ) : (
    <View style={{ height: 1, alignSelf: "stretch", marginHorizontal: p.inset ?? 0, backgroundColor: C.line }} />
  );
}

// 提示：自绘的小纸条（不用系统提示），一句名字加快捷键。from 为它从哪一侧浮出（1 从下往上，-1 从上往下）
export function Tip(p: { label: string; keys?: string; id?: string; from?: 1 | -1 }) {
  const motion = enter(3 * (p.from ?? 1), 0.98);
  return (
    <View
      testID={p.id ?? "tip"}
      style={{
        ...paper(R.xs + 2),
        ...motion,
        flexDirection: "row",
        alignItems: "center",
        gap: SP.s8 - 2,
        height: Z.tip,
        paddingHorizontal: SP.s8,
        pointerEvents: "none",
      }}
    >
      <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.ink, numberOfLines: 1 }}>{p.label}</Text>
      {p.keys ? <Text style={{ fontFamily: F.ui, fontSize: T.meta, color: C.meta, numberOfLines: 1 }}>{p.keys}</Text> : null}
    </View>
  );
}

// 提醒条：一句缺了什么，加一个去处理的入口；暖黄底，整条可点。round 为胶囊（浮在屏幕上），默认是面板里的方角
export function Notice(p: { id: string; label: string; action: string; onPress: () => void; round?: boolean }) {
  return (
    <View
      testID={p.id}
      role="button"
      accessibilityLabel={`${p.label} · ${p.action}`}
      onPress={p.onPress}
      style={{
        ...springy("snappy"),
        flexDirection: "row",
        alignItems: "center",
        gap: SP.s8,
        minHeight: Z.control - 2,
        paddingVertical: SP.s4,
        paddingHorizontal: SP.s8 + (p.round ? SP.s4 : 0),
        borderRadius: p.round ? R.pill : R.button,
        borderWidth: 1,
        borderColor: C.transparent,
        backgroundColor: C.warnBg,
        cursor: "pointer",
      }}
      hoverStyle={{ borderColor: alpha(C.warn, 0.45) }}
      activeStyle={{ transform: `scale(${(1 + STATE.pressed.scale) / 2 + 0.01})` }}
      focusVisibleStyle={{ outlineWidth: STATE.focus.width, outlineColor: STATE.focus.ring, outlineOffset: STATE.focus.offset }}
    >
      <Label size={T.caption} color={C.warn} flex={!p.round}>
        {p.label}
      </Label>
      <Label size={T.caption} color={C.warn} weight={T.semibold}>
        {p.action}
      </Label>
    </View>
  );
}

// 文字按钮：暖白纸面。primary 是批注的主操作，用朱红字与朱红描边标出，不用墨色实底；其余为发丝线描边
export function Button(p: { id: string; label: string; icon?: Glyph; action: () => void; primary?: boolean }) {
  const fg = p.primary ? C.mark : C.ink;
  return (
    <View
      testID={p.id}
      role="button"
      accessibilityLabel={p.label}
      onPress={p.action}
      style={{
        ...springy("snappy"),
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: SP.s4 + 2,
        height: Z.control,
        paddingHorizontal: SP.s12,
        borderRadius: R.button,
        borderWidth: 1,
        borderColor: p.primary ? alpha(C.mark, 0.55) : C.line,
        backgroundColor: C.paper,
        cursor: "pointer",
      }}
      hoverStyle={{ backgroundColor: p.primary ? alpha(C.mark, 0.06) : C.raised, borderColor: p.primary ? C.mark : C.lineStrong }}
      activeStyle={{ transform: `scale(${(1 + STATE.pressed.scale) / 2 + 0.01})` }}
      focusVisibleStyle={{ outlineWidth: STATE.focus.width, outlineColor: STATE.focus.ring, outlineOffset: STATE.focus.offset }}
    >
      {p.icon ? <Icon name={p.icon} size={Z.iconSm} color={fg} /> : null}
      <Label size={T.sm} color={fg} weight={T.medium}>
        {p.label}
      </Label>
    </View>
  );
}

export function Label(p: {
  children: string;
  size?: number;
  color?: string;
  weight?: "400" | "500" | "600";
  lines?: number;
  id?: string;
  flex?: boolean;
}) {
  return (
    <Text
      testID={p.id}
      style={{
        fontFamily: F.ui,
        fontSize: p.size ?? T.sm,
        color: p.color ?? C.ink,
        fontWeight: p.weight ?? "400",
        numberOfLines: p.lines ?? 1,
        ...(p.flex ? { flex: 1, flexShrink: 1 } : {}),
      }}
    >
      {p.children}
    </Text>
  );
}

// 角标上写的字：数目超过 99 写 99+
export const badgeText = (n: number | string) => (typeof n === "number" && n > 99 ? "99+" : String(n));
// 等宽数字一个字约占字号的 0.62：角标按字数算宽度，不靠所在容器剩多少宽（容器窄时字会折成两行）
const DIGIT = 0.62;
const BADGE_RIM = 1.5; // 白描边
// 角标的宽：字宽加两侧留白与描边，至少和高一样（一位数是正圆），字多了横向变长成药丸
export const badgeWidth = (n: number | string, size: number = Z.badge) =>
  Math.max(size, Math.ceil(badgeText(n).length * T.meta * DIGIT) + 2 * (SP.s4 + BADGE_RIM));

// 批注编号：朱红药丸、白字、白描边，压在任何底色上都看得清。一行、等宽数字，字多了横向变长
export function Badge(p: { n: number | string; size?: number; id?: string }) {
  const size = p.size ?? 20;
  return (
    <View
      testID={p.id}
      style={{
        width: badgeWidth(p.n, size),
        height: size,
        flexShrink: 0,
        borderRadius: R.pill,
        backgroundColor: C.mark,
        borderWidth: BADGE_RIM,
        borderColor: C.paper,
        alignItems: "center",
        justifyContent: "center",
        boxShadow: S.layered,
        pointerEvents: "none",
      }}
    >
      <Text
        testID={p.id ? p.id + "-n" : undefined}
        style={{ fontFamily: F.ui, color: C.inverse, fontSize: T.meta, fontWeight: T.semibold, fontVariant: ["tabular-nums"], numberOfLines: 1 }}
      >
        {badgeText(p.n)}
      </Text>
    </View>
  );
}

// 件数角标：pulse 每变一次（刚记下一条）就胀一下再弹回，不因别的原因动
export function CountBadge(p: { n: number; pulse?: number; id?: string }) {
  const m = createMotion();
  let seen: number | undefined;
  effect(() => {
    const k = p.pulse;
    if (seen !== undefined && k !== seen && !reduceMotion()) {
      m.scale.set(M.pulse);
      void m.scale.spring(1, physics("snappy"));
    }
    seen = k;
  });
  return (
    <View style={{ ...m.style, pointerEvents: "none" }}>
      <Badge n={p.n} size={Z.badge} id={p.id} />
    </View>
  );
}
