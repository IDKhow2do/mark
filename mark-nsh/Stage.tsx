/**
 * [INPUT]: 依赖 pick 的拾取状态与动作（含粒度的 usefulLevels / crumbOf / showsCrumb）、ui 的「换粒度」提示、dock 的屏幕列表与拖动影子、geometry 的坐标换算、prompt 的元素名、
 *           design 的颜色与组件（高亮框滑动用 glide）、Composer、Attachments 的看大图（ImageViewer，画在可见区里）、Handle 的 Pill、self 的 Origin、system 的 takeKeyboard、ui 的 notify、geometry 的 hintOnTop，NSH 的 Window、View、Text 与 focusedWindow（写批注时键盘被别的应用抢走就拿回来）。
 * [OUTPUT]: 提供 Stages：每块显示器一扇全屏透明窗口，拾取时接指针，拖把手时只画影子；StageLayer 为单屏内容，预览直接铺用；
 *           WHISPER / whisperAt：框旁一句话的尺寸与位置（Probe 按它报位置）。
 * [POS]: Mark 的拾取层。只做本屏坐标与全局坐标的换算和绘制，判断都交给 pick.ts。
 *        它是不激活应用的面板：拿键盘（打字、Esc）而不抢前台，菜单栏仍是原应用的。NSH 的 overlay 默认不能成为键盘窗口，
 *        这里显式 focusable。显示器的编号与范围变了才重建这扇窗；程序坞、菜单栏显隐只改可见区，现读，不重建（免得丢掉拖到一半的框）。
 *        框文字时按字画高亮（每行一段，不是一个大框）；正在识别、没读到字写在框旁，没读到时框留着并给「改成框区域」。
 *        按住 ⇧ 时输入框开着也接着悬停，单击把元素加进这一条（每个元素一个框与字母 a、b、c）；⌘ 拖动从元素拉一根箭头到松手处（挪到这里），
 *        记下后编号与箭头留在屏上。按住 ⌥ 时光标变十字、元素高亮让开，指针处一个点写出会记下的坐标，提示里 ⌥ 一项亮起（单击记位置）；
 *        底部一条手势提示只在拾取中出现（含「按住 ⌃ 说话」），没有辅助功能授权时上面多一条提醒，点它去开；正在选的东西落在底边一带时提示挪到顶边。
 *        Windows 单击跨屏窗口时，输入框和键盘归点击所在屏。拿键盘时窗口还没出现就隔一会儿再要。
 *        拖动中的影子沿速度方向略微拉长（squish 弹簧），只改 transform，不动影子的位置；从展开起拖时影子先展开再收起（GhostPill）；
 *        被桌面外沿吸住时画 Handle 的 Morph（胶囊渐变成细条），落定时从松手时的样子接着变成细条。
 *        影子按自己的展开朝向画（换朝向时里面的笔与抓手跳一下），落定动画按落点的朝向画，落定后不再换一次。
 *        悬停高亮框与元素名小签在元素之间按 spring-hover 弹簧滑过去，Windows 用单个圆角框做布局动画，
 *        刚出现直接到位；减少动效时不移动，只淡一下。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { cleanup, computed, createAnimatedValue, createMotion, effect, platform, reduceMotion, signal, Text, untracked, View, type AnimatedValue, type ViewRef } from "nsh";
import { focusedWindow, Window } from "nsh/desktop";
import { Composer } from "./Composer";
import { ImageViewer, viewing } from "./Attachments";
import { alpha, Badge, C, ease, F, glide, M, Notice, paper, physics, R, S, SP, T, VEIL } from "./design";
import { ghost, LAND_MS, landing, screens, shapeOf } from "./dock";
import { anchorNear, center, chipAt, contains, hintOnTop, intersects, OPEN, PILL, screenAt, toLocal, union, type Screen } from "./geometry";
import { Morph, Pill } from "./Handle";
import { partLetter } from "./overview";
import { talkKey } from "./talk";
import type { Element, Point, Rect, Target } from "./os";
import {
  access,
  adding,
  asArea,
  box,
  chosen,
  crumbOf,
  down,
  drag,
  draft,
  hover,
  hovered,
  picking,
  pins,
  reading,
  selecting,
  showsCrumb,
  step,
  textBox,
  textOn,
  up,
  usefulLevels,
  whisper,
  type Draft,
  type Whisper,
} from "./pick";
import { describe, elementName } from "./prompt";
import { Origin } from "./self";
import { os, osAsync } from "./system";
import { notify, STEP_TIP_TEXT, stepTip } from "./ui";

const WHEEL_STEP = 40; // 触控板累计这么多点才跳一级，鼠标滚轮一格一级

function Frame(p: { r: Rect; kind?: "text" | "pin" | "live"; hover?: { ref: (node: ViewRef) => void; fade: AnimatedValue } }) {
  const text = p.kind === "text";
  return (
    <View
      ref={p.hover?.ref}
      testID={p.hover ? "live-frame" : undefined}
      style={{
        position: "absolute",
        left: p.r.x,
        top: p.r.y,
        width: Math.max(p.r.w, 1),
        height: Math.max(p.r.h, 1),
        opacity: p.hover?.fade ?? 1,
        borderRadius: text ? 2 : platform.os === "windows" ? 5 : 3,
        borderWidth: text ? 0 : p.kind === "pin" ? 1 : 1.5,
        borderColor: p.kind === "pin" ? alpha(C.mark, 0.55) : C.mark,
        backgroundColor: text ? alpha(C.mark, 0.16) : p.kind === "pin" ? C.transparent : alpha(C.mark, 0.07),
        pointerEvents: "none",
      }}
    />
  );
}

// 「把它挪到这里」的箭头：从 a 到 b（本屏坐标），朱红细线加两道箭头，外侧一圈纸色让它在任何内容上都看得清
const ARROW = { line: 2, halo: 1.5, head: 10, spread: 28 };
function Arrow(p: { a: Point; b: Point; id?: string }) {
  const dx = p.b.x - p.a.x,
    dy = p.b.y - p.a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return null;
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const bar = (at: Point, length: number, deg: number) => (
    <View
      style={{
        position: "absolute",
        left: at.x,
        top: at.y - ARROW.line / 2,
        width: length,
        height: ARROW.line,
        borderRadius: R.pill,
        backgroundColor: C.mark,
        boxShadow: S.layered,
        transformOrigin: "left center",
        transform: [{ rotate: `${deg}deg` }],
        pointerEvents: "none",
      }}
    />
  );
  return (
    <View testID={p.id} style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1, pointerEvents: "none" }}>
      {bar(p.a, len, angle)}
      {bar(p.b, ARROW.head, angle + 180 - ARROW.spread)}
      {bar(p.b, ARROW.head, angle + 180 + ARROW.spread)}
    </View>
  );
}

const CHIP_W = 300;

// 框旁的一句话（正在识别、没读到字）：像输入框一样贴在框下方，放不下就上方；Probe 也按它报位置
export const WHISPER = { w: 260, h: 28 };
export const whisperAt = (w: Whisper, visible: Rect): Point => anchorNear(w.near, WHISPER, visible);
function WhisperChip(p: { w: Whisper; visible: Rect; origin: Point }) {
  const at = whisperAt(p.w, p.visible);
  return (
    <View
      testID="whisper"
      style={{ position: "absolute", left: at.x - p.origin.x, top: at.y - p.origin.y, width: WHISPER.w, alignItems: "flex-start", pointerEvents: "box-none" }}
    >
      {p.w.scene ? (
        <Notice id="asArea" round label={p.w.text} action="改成框区域" onPress={() => void asArea()} />
      ) : (
        <View style={{ ...paper(R.pill), height: WHISPER.h, justifyContent: "center", paddingHorizontal: SP.s12, pointerEvents: "none" }}>
          <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: p.w.busy ? C.sub : C.ink }}>{p.w.text}</Text>
        </View>
      )}
    </View>
  );
}

// 元素名小签：当前这一级的名字；不止一级可换时带 ↑↓。跟着高亮框一起滑
// 位置只看本屏可见区（去掉菜单栏与程序坞），整屏大的窗口也不会把小签挤到程序坞底下
function Chip(p: { at: Glide }) {
  return (
    <View
      testID="chip"
      style={{
        ...paper(R.button),
        position: "absolute",
        left: 0,
        top: 0,
        opacity: p.at.fade,
        transform: [{ translateX: p.at.chip.translateX }, { translateY: p.at.chip.translateY }],
        height: 24,
        maxWidth: CHIP_W,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 8,
        pointerEvents: "none",
      }}
    >
      {/* 外层的签一直在（位置走弹簧），里面的名字随悬停结果换 */}
      {hovered() ? <ChipBody h={hovered()!} /> : null}
    </View>
  );
}
// 外框相同的几级算一级（usefulLevels），只剩一级时不写 ↑↓；第一次换粒度之前写明「↑ 选大一圈 · ↓ 选小一圈」。
// 刚按过 ↑↓ 时名字换成层级「外一圈 › 这一圈 › 里一圈」，M.crumb 后淡回名字
function ChipBody(p: { h: { target: Target; level: number } }) {
  const { h } = p;
  const chain = h.target.chain;
  return (
    <>
      {showsCrumb(h.target) ? (
        <Crumb {...crumbOf(chain, h.level)} />
      ) : (
        <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.ink, numberOfLines: 1, flexShrink: 1 }}>{elementName(chain[h.level]!)}</Text>
      )}
      {usefulLevels(chain).length > 1 ? (
        <Text testID="chip-step" style={{ fontFamily: F.ui, fontSize: T.meta, color: C.meta, numberOfLines: 1, flexShrink: 0 }}>
          {stepTip() ? STEP_TIP_TEXT : "↑↓"}
        </Text>
      ) : null}
    </>
  );
}
// 层级：只写角色名，这一圈加粗。每次换粒度都重新画，停 M.crumb 后淡出（减少动效时直接换回名字）
function Crumb(p: { outer: string | null; here: string; inner: string | null }) {
  const fade = createAnimatedValue(1);
  if (!reduceMotion()) {
    const t = setTimeout(() => void fade.timing(0, { duration: M.fast }), M.crumb - M.fast);
    cleanup(() => clearTimeout(t));
  }
  const word = (text: string, here = false) => (
    <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: here ? C.ink : C.sub, fontWeight: here ? T.semibold : "400", numberOfLines: 1 }}>{text}</Text>
  );
  const sep = () => <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.meta }}>›</Text>;
  return (
    <View testID="chip-crumb" style={{ flexDirection: "row", alignItems: "center", gap: SP.s4, flexShrink: 1, opacity: fade }}>
      {p.outer ? word(p.outer) : null}
      {p.outer ? sep() : null}
      {word(p.here, true)}
      {p.inner ? sep() : null}
      {p.inner ? word(p.inner) : null}
    </View>
  );
}

// ---- 悬停高亮：在元素之间滑过去 ----
// 框与小签各用一组原生动画值，按 spring-hover 弹簧走：临界阻尼不过冲，中途换目标从当下的位置与速度接着走，不跳也不重来。
// Windows 分数缩放下，1pt 的底图先取整为物理像素再放大，长度和右下角的平移会错位。
// 所以 Windows 复用拖选的 Frame，整框做布局动画。其他平台保留四边各自缩放的原生动效。
// 减少动效时不移动，换元素时淡一下（短促的交叉淡入）。动画值按屏建一次，换屏不重建
type Glide = {
  box: ReturnType<typeof createMotion>; // translateX/Y = 左上角，scaleX/Y = 宽高（本屏坐标）
  chip: ReturnType<typeof createMotion>; // translateX/Y = 小签左上角
  fade: AnimatedValue;
  shown: Rect | null; // 上一次停到的目标；null 表示刚出现，直接到位
};
const glides = new Map<string, Glide>();
const glideOf = (id: string) => {
  let g = glides.get(id);
  if (!g) glides.set(id, (g = { box: createMotion(), chip: createMotion(), fade: createAnimatedValue(1), shown: null }));
  return g;
};
const EDGE = 1.5; // 高亮框的边线粗细，与 Frame 的 live 一致
function glideTo(g: Glide, r: Rect | null, chip: Point, frame?: ViewRef) {
  const before = g.shown;
  g.shown = r;
  if (!r) return;
  const box = { translateX: r.x, translateY: r.y, scaleX: Math.max(r.w, 1), scaleY: Math.max(r.h, 1) };
  const tag = { translateX: chip.x, translateY: chip.y };
  const jump = !before || reduceMotion();
  if (platform.os !== "windows") glide(g.box, box, jump);
  else if (!jump) frame?.animateLayout({ type: "spring", ...physics("hover") });
  glide(g.chip, tag, jump);
  if (before && reduceMotion()) {
    g.fade.set(0.35);
    void g.fade.timing(1, { duration: M.instant });
  }
}
function Highlight(p: { g: Glide }) {
  const { translateX: x, translateY: y, scaleX: w, scaleY: h } = p.g.box;
  const solid = { position: "absolute" as const, left: 0, top: 0, transformOrigin: "top left", pointerEvents: "none" as const, opacity: p.g.fade };
  const edge = { ...solid, backgroundColor: C.mark };
  return (
    <>
      <View
        testID="live-frame"
        style={{ ...solid, width: 1, height: 1, backgroundColor: alpha(C.mark, 0.07), transform: [{ translateX: x }, { translateY: y }, { scaleX: w }, { scaleY: h }] }}
      />
      <View style={{ ...edge, width: 1, height: EDGE, transform: [{ translateX: x }, { translateY: y }, { scaleX: w }] }} />
      <View style={{ ...edge, width: 1, height: EDGE, transform: [{ translateX: x }, { translateY: y.add(h).add(-EDGE) }, { scaleX: w }] }} />
      <View style={{ ...edge, width: EDGE, height: 1, transform: [{ translateX: x }, { translateY: y }, { scaleY: h }] }} />
      <View style={{ ...edge, width: EDGE, height: 1, transform: [{ translateX: x.add(w).add(-EDGE) }, { translateY: y }, { scaleY: h }] }} />
    </>
  );
}

// 手势提示：手势用正文色，动作用次级色。文字开关开着时，拖动一项换成框文字
const ALT = platform.os === "macos" ? "⌥" : "Alt";
const POINT = ALT + " 单击";
const TALK = () => "按住 " + talkKey();
const SHIFT = platform.os === "macos" ? "⇧" : "Shift";
// ⌘ 拖动挪到；Windows 的 Win 键不好按，用 Ctrl（与按住说话不冲突：拖动中不开始听）
const MOVE_KEY = platform.os === "macos" ? "⌘" : "Ctrl";
const moveHeld = (m: { platform: boolean; control: boolean } | undefined) => !!(platform.os === "macos" ? m?.platform : m?.control);
const gestures = (): [string, string][] =>
  textOn()
    ? [["拖动", "框文字"], ["单击", "选元素"], [POINT, "记位置"], [TALK(), "说话"], ["Esc", "退出"]]
    : [
        ["单击", "选元素"],
        [platform.os === "windows" ? "↑↓ / 滚轮" : "↑↓", "范围"],
        ["拖动", "框区域"],
        [POINT, "记位置"],
        [SHIFT + " 单击", "多选"],
        [MOVE_KEY + " 拖动", "挪到"],
        [TALK(), "说话"],
        ["Esc", "退出"],
      ];
// 按住 ⌥：单击记位置。全部屏共用：光标变十字、元素高亮让开，指针处画一个点并写出会记下的坐标，提示里 ⌥ 那一项亮起
const altHeld = signal(false);
const altAt = signal<Point | null>(null); // 按住 ⌥ 时指针的全局位置；松开即清
// 贴在可见区底边上方：程序坞（层级比拾取层高）不会盖住它。横向在可见区里居中，宽随内容。
// 没有辅助功能授权时，上面多一条提醒：系统层只能给整个窗口，点它去开。
// 正在选的东西（高亮的元素、拖着的框）落在底边这一带而没碰到顶边那一带时，整条挪到可见区顶部，不挡住它
const HINT = { h: 28, inset: 28, band: 28 * 2 + 36 + 8 }; // 提示高、离可见区边、占的一带（提示 + 边距 + 提醒 + 间距）
function hintUp(visible: Rect) {
  const b = box();
  return hintOnTop(visible, [chosen()?.frame, b ? union(b.from, b.to) : undefined], HINT.band);
}
function Hint(p: { visible: Rect; up: boolean }) {
  const h = HINT.h;
  return (
    <View
      style={{
        position: "absolute",
        top: p.visible.y + (p.up ? HINT.inset : 0),
        left: p.visible.x,
        width: p.visible.w,
        height: p.visible.h - HINT.inset,
        alignItems: "center",
        justifyContent: p.up ? "flex-start" : "flex-end",
        gap: SP.s8,
        pointerEvents: "box-none",
      }}
    >
      {access() ? null : (
        <Notice
          id="access-notice"
          round
          label="没有辅助功能权限，只能选整个窗口"
          action="去开启"
          onPress={() => os().openPermissionSettings("accessibility")}
        />
      )}
      <View
        testID="hint"
        style={{ ...paper(R.pill), height: h, flexDirection: "row", alignItems: "center", gap: SP.s8, paddingHorizontal: SP.s8 + 2, pointerEvents: "none" }}
      >
        {reading() ? (
          <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.sub }}>正在识别文字…</Text>
        ) : (
          gestures().map(([how, what]) => {
            const lit = how === POINT && altHeld();
            return (
              <View
                testID={lit ? "hint-point-on" : undefined}
                style={{ ...ease(), flexDirection: "row", gap: SP.s4 + 1, paddingHorizontal: SP.s4, paddingVertical: SP.s2, borderRadius: R.pill, backgroundColor: lit ? C.onFill : C.transparent }}
              >
                <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: lit ? C.mark : C.ink, fontWeight: T.medium }}>{how}</Text>
                <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: lit ? C.mark : C.meta }}>{what}</Text>
              </View>
            );
          })
        )}
      </View>
    </View>
  );
}

// 按住 ⌥ 时指针处的点与坐标：写的就是单击后记下的那句（窗口内坐标，没有窗口时为屏幕坐标）
function PointMark(p: { at: Point; visible: Rect }) {
  const label = describe({ kind: "point", area: { ...p.at, w: 1, h: 1 }, target: hovered()?.target });
  const dot = SP.s8 + 2;
  const right = p.at.x + 14 + CHIP_W <= p.visible.x + p.visible.w;
  return (
    <>
      <View
        testID="point-dot"
        style={{
          position: "absolute",
          left: p.at.x - dot / 2,
          top: p.at.y - dot / 2,
          width: dot,
          height: dot,
          borderRadius: R.pill,
          backgroundColor: C.mark,
          borderWidth: 2,
          borderColor: C.paper,
          boxShadow: S.layered,
          pointerEvents: "none",
        }}
      />
      <View
        style={{
          position: "absolute",
          top: p.at.y + SP.s8,
          ...(right ? { left: p.at.x + SP.s12 } : { left: p.at.x - SP.s12 - CHIP_W, alignItems: "flex-end" as const }),
          width: CHIP_W,
          pointerEvents: "none",
        }}
      >
        <View style={{ ...paper(R.button), height: 24, justifyContent: "center", paddingHorizontal: SP.s8 }}>
          <Text testID="point-label" style={{ fontFamily: F.ui, fontSize: T.caption, color: C.mark, numberOfLines: 1 }}>
            {label}
          </Text>
        </View>
      </View>
    </>
  );
}

// 影子的弹性：每次移动把它拉到当下的长短，再交给 squish 弹簧往回弹；持续拖动就一直略长，停下即晃回原形。
// 只走原生动画值，不多一次界面提交；减少动效时不变形。全部屏共用一组动画值，只建一次（不留下要回收的动画值）
let shared: ReturnType<typeof createMotion> | null = null;
const squishy = () => (shared ??= createMotion());
// 拖动中的影子沿速度方向拉长、另一向略收，最多 M.stretch
function stretch(v: { vx: number; vy: number }): [number, number] {
  const speed = Math.hypot(v.vx, v.vy);
  if (!speed) return [1, 1];
  const k = Math.min(speed * 0.04, M.stretch);
  const ux = (v.vx / speed) ** 2,
    uy = (v.vy / speed) ** 2;
  return [1 + k * ux - (k / 2) * uy, 1 + k * uy - (k / 2) * ux];
}

// 一块屏上的全部绘制与指针处理；StageWindow 把它装进全屏透明窗口，预览把它铺在假桌面上
export function StageLayer(p: { screen: Screen }) {
  const s = p.screen;
  const global = (q: Point): Point => ({ x: q.x + s.frame.x, y: q.y + s.frame.y });
  const local = (r: Rect) => toLocal(r, s);
  const mine = (r: Rect) => screenAt(screens(), center(r)).id === s.id;
  let wheel = 0;
  const alt = altHeld;
  // 退出拾取即松开 ⌥ 的状态
  effect(() => {
    if (picking()) return;
    altHeld.set(false);
    altAt.set(null);
  });
  const squish = squishy();
  // 悬停高亮：要画的目标（本屏坐标）。只在目标真的变了时推一次弹簧；框这棵子树只在出现与消失时重建
  const glide = glideOf(s.id);
  let hoverFrame: ViewRef | undefined;
  const hoverStyle = { ref: (node: ViewRef) => { hoverFrame = node; }, fade: glide.fade };
  const lit = computed(
    () => {
      const e = picking() && !alt() && (!box() || box()!.move) && (!draft() || adding()) ? chosen() : null;
      return e && mine(e.frame) ? local(e.frame) : null;
    },
    { equals: (a, b) => a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h) },
  );
  const litHere = computed(() => !!lit());
  effect(() => {
    const r = lit();
    untracked(() => glideTo(glide, r, r ? chipAt(r, { w: CHIP_W, h: 24 }, local(s.visible)) : { x: 0, y: 0 }, hoverFrame));
  });
  // 影子在不在本屏：单独算成一个布尔，拖动中它不变，影子这棵子树就不会每一步都重建（只改位置）
  const ghostHere = computed(() => !!ghost() && intersects(ghost()!, s.frame));
  // 同理：被边缘吸住没有、是不是展开的样子，各自是一个布尔，只在变的那一刻换子树；大小与几成由属性跟着走
  const pulling = computed(() => !!ghost()?.pull);
  const ghostOpen = computed(() => ghost()?.fold !== undefined);
  // 只在影子真的挪了时按速度拉长；收起展开的影子那一次提交不挪位置，不再拉一次。被边缘吸住时不拉长（形状交给变形）
  let lastAt: Point | null = null;
  effect(() => {
    const g = ghost();
    const moved = !!g && (!lastAt || lastAt.x !== g.x || lastAt.y !== g.y);
    lastAt = g ? { x: g.x, y: g.y } : null;
    if (!g || !moved || g.pull || reduceMotion()) return;
    const [sx, sy] = stretch(g);
    if (sx === 1 && sy === 1) return;
    squish.scaleX.set(sx);
    squish.scaleY.set(sy);
    void squish.scaleX.spring(1, physics("squish"));
    void squish.scaleY.spring(1, physics("squish"));
  });
  return (
      <View style={{ flex: 1 }}>
        {picking() ? (
          <View
            testID={"surface-" + s.id}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              right: 0,
              bottom: 0,
              backgroundColor: VEIL,
              cursor: alt() ? "crosshair" : textOn() ? "text" : "default",
            }}
            onMouseMove={(e) => {
              const held = !!e.modifiers?.alt;
              if (held !== alt()) alt.set(held);
              const shift = !!e.modifiers?.shift;
              if (shift !== adding()) adding.set(shift);
              // 只在按住 ⌥ 时逐步记下指针：平时移动不多一次提交
              if (held || altAt()) altAt.set(held ? global(e.pagePosition) : null);
              hover(global(e.pagePosition));
            }}
            onWheel={(e) => {
              wheel += e.deltaMode === "lines" ? Math.sign(e.delta.y) * WHEEL_STEP : e.delta.y;
              if (Math.abs(wheel) < WHEEL_STEP) return;
              step(wheel < 0 ? 1 : -1); // 往上滚变粗，往下滚变细
              wheel = 0;
            }}
            onTouchStart={(e) => down(global({ x: e.pageX, y: e.pageY }), { shift: !!e.modifiers?.shift, move: moveHeld(e.modifiers) })}
            onTouchMove={(e) => drag(global({ x: e.pageX, y: e.pageY }))}
            onTouchEnd={(e) => up(global({ x: e.pageX, y: e.pageY }), !!e.modifiers?.alt)}
            onTouchCancel={() => box.set(null)}
          />
        ) : null}
        {litHere() ? (
          <>
            {platform.os === "windows" ? <Frame r={lit()!} kind="live" hover={hoverStyle} /> : <Highlight g={glide} />}
            <Chip at={glide} />
          </>
        ) : null}
        {box()?.move && mine(union(box()!.from, box()!.from)) ? (
          <Arrow a={local({ ...center(chosen()?.frame ?? union(box()!.from, box()!.from)), w: 0, h: 0 })} b={local({ ...box()!.to, w: 0, h: 0 })} id="arrow-live" />
        ) : null}
        {box() && !box()!.move && !box()!.add && !(textOn() && selecting()?.fragments.length) ? (
          <Frame
            r={local(textOn() ? textBox(union(box()!.from, box()!.to)) : union(box()!.from, box()!.to))}
            kind={textOn() ? "text" : "live"}
          />
        ) : null}
        {textOn() && selecting()
          ? selecting()!
              .fragments.filter(mine)
              .map((f) => <Frame r={local(f)} kind="text" />)
          : null}
        {whisper() && mine(whisper()!.near) ? (
          <>
            {whisper()!.busy && selecting()?.fragments.length ? null : (
              <Frame r={local(whisper()!.near)} kind={whisper()!.busy ? "text" : "live"} />
            )}
            <WhisperChip w={whisper()!} visible={s.visible} origin={{ x: s.frame.x, y: s.frame.y }} />
          </>
        ) : null}
        {pins()
          .filter((pin) => mine(pin.rect))
          .map((pin) => (
            <>
              {pin.kind === "point" ? null : <Frame r={local(pin.rect)} kind={pin.kind === "text" ? "text" : "pin"} />}
              {pin.to ? <Arrow a={local({ ...center(pin.rect), w: 0, h: 0 })} b={local({ ...pin.to, w: 0, h: 0 })} /> : null}
              <View style={{ position: "absolute", left: local(pin.rect).x - 10, top: local(pin.rect).y - 10 }}>
                <Badge n={pin.label ?? pin.n} id={"pin-" + (pin.label ?? pin.n)} />
              </View>
            </>
          ))}
        {draft() && draftScreen(draft()!) === s.id ? (
          <>
            {draft()!.marks?.length ? (
              draft()!.marks!.filter(mine).map((m) => <Frame r={local(m)} kind="text" />)
            ) : draft()!.targets ? (
              draft()!.targets!.map((t, k) => (
                <>
                  <Frame r={local(t.chain[0]!.frame)} kind="live" />
                  <View style={{ position: "absolute", left: local(t.chain[0]!.frame).x - 8, top: local(t.chain[0]!.frame).y - 8 }}>
                    <Badge n={partLetter(k)} size={16} id={"part-" + partLetter(k)} />
                  </View>
                </>
              ))
            ) : (
              <Frame r={local(draft()!.rect)} kind={draft()!.kind === "text" ? "text" : "live"} />
            )}
            {draft()!.moveTo ? (
              <Arrow a={local({ ...center(draft()!.moveTo!.from), w: 0, h: 0 })} b={local({ ...draft()!.moveTo!.to, w: 0, h: 0 })} id="arrow" />
            ) : null}
            <Composer screen={s} />
            {viewing()?.host === "stage" ? <ImageViewer {...local(s.visible)} /> : null}
          </>
        ) : null}
        {picking() && alt() && altAt() && !box() && !draft() && contains(s.frame, altAt()!) ? (
          <PointMark at={{ x: altAt()!.x - s.frame.x, y: altAt()!.y - s.frame.y }} visible={local(s.visible)} />
        ) : null}
        {picking() && !draft() && contains(s.frame, os().pointer()) ? <Hint visible={local(s.visible)} up={hintUp(s.visible)} /> : null}
        {landing() && intersects(landing()!.to.rect, s.frame) ? <Landing screen={s} /> : null}
        {ghostHere() ? (
          <View testID="ghost" style={{ position: "absolute", left: local(ghost()!).x, top: local(ghost()!).y }}>
            <View style={squish.style}>
              {pulling() ? (
                <Morph
                  w={ghost()?.w ?? PILL.w}
                  h={ghost()?.h ?? PILL.h}
                  edge={ghost()?.pull?.edge ?? "right"}
                  e={ghost()?.pull?.e ?? 0}
                  corner={ghost()?.pull?.corner}
                  ec={ghost()?.pull?.ec}
                />
              ) : (
                <GhostPill open={ghostOpen()} fold={ghost()?.fold ?? 1} side={ghost()?.side} />
              )}
            </View>
          </View>
        ) : null}
      </View>
  );
}

// 拖动中收起的影子：外框就是收起的把手（抓手那端钉在指针下），展开的样子朝 side 那一侧伸出去，收起时缩回
function GhostPill(p: { open: boolean; fold: number; side?: "left" | "right" }) {
  return (
    <View style={{ width: PILL.w, height: PILL.h }}>
      <View style={{ position: "absolute", top: 0, ...(p.side === "left" ? { right: 0 } : { left: 0 }) }}>
        <Pill ghost hop side={p.side} open={p.open} width={OPEN.w + (PILL.w - OPEN.w) * Math.min(p.fold, 1)} />
      </View>
    </View>
  );
}

// 松手后的落定：影子从松手处滑到落点。贴边时影子已被吸得半像细条：这里从松手时的大小与位置接着变成细条
// （细条大小画好，按比例从松手时的大小缩放回来），落定后换成真的细条
function Landing(p: { screen: Screen }) {
  const l = landing()!;
  const to = toLocal(l.to.rect, p.screen);
  const time = reduceMotion() ? 0 : LAND_MS;
  const edge = l.to.edge;
  const r = l.to.rect;
  const keyframes = edge
    ? { translateX: [l.from.x - r.x, 0], translateY: [l.from.y - r.y, 0], scaleX: [l.from.w / r.w, 1], scaleY: [l.from.h / r.h, 1] }
    : { translateX: [l.from.x - r.x, 0], translateY: [l.from.y - r.y, 0] };
  const slide = createMotion({ enter: { keyframes, duration: time, easing: M.easeOut } }).style;
  return (
    <View testID="landing" style={{ position: "absolute", left: to.x, top: to.y, pointerEvents: "none", transformOrigin: "top left", ...slide }}>
      {edge ? <Morph w={r.w} h={r.h} edge={edge} e={1} corner={l.to.corner} ec={1} /> : <Pill ghost side={shapeOf(l.to)?.side} />}
    </View>
  );
}

// 要键盘：刚打开的拾取层要等窗口真正出现才当得了键盘窗口，没拿到就隔一会儿再要，至多 KEY.tries 次。
// 拿不到键盘时 AppKit 不把指针移动送给它，悬停高亮会停住；拾取关了或换了草稿就不再要
const draftScreen = (d: Draft) => screenAt(screens(), d.click ?? center(d.rect)).id;
const KEY = { tries: 12, every: M.instant };
async function takeKeyboard(id: string, frame: Rect, d: Draft | null) {
  for (let i = 0; i < KEY.tries; i++) {
    if (!picking() || draft() !== d) return;
    Window.get(id)?.focus();
    if (await osAsync().takeKeyboard(frame).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, KEY.every));
  }
}

// 写批注时键盘被别的应用的窗口抢走（比如自动测试弹出来的窗口）：批注的目标在选中那一刻就定了，不会跟着变；
// 只是键盘要拿回来，免得后面打的字和回车落到那扇窗里。拾取层盖满整块屏，人点不到别的应用，丢键盘不是人要的。
// 等一下再看：键盘落在 Mark 自己的窗口上（看大图、审阅下拉、设置）就不抢；只在这条输入框还开着时拿回，说一句
const RECLAIM_AFTER = 120;
function reclaimKeyboard(id: string, frame: Rect, d: Draft) {
  setTimeout(() => {
    if (!picking() || draft() !== d || focusedWindow()) return;
    notify("有窗口抢走了键盘，已拿回到输入框");
    void takeKeyboard(id, frame, d);
  }, RECLAIM_AFTER);
}

function StageWindow(p: { screen: Screen }) {
  const s = p.screen;
  const id = "stage-" + s.id;
  // 开始拾取时，指针所在那块屏的拾取层拿键盘；输入框出现在哪块屏，键盘就跟到哪块。
  // 拾取层不激活 Mark（前台仍是原应用），focus() 之后再请系统层把它定为键盘窗口：点在哪儿都不让出键盘
  effect(() => {
    const d = draft();
    if (!picking()) return;
    const here = d ? draftScreen(d) === s.id : contains(s.frame, os().pointer());
    if (!here) return;
    // 只跟着拾取开关、草稿与屏幕走：别的窗口开关（提示条、审阅下拉）不该让这里重新要键盘，重新要的那一下会吞掉按键
    untracked(() => void takeKeyboard(id, s.frame, d));
  });
  return (
    <Window
      id={id}
      kind="overlay"
      title="Mark"
      frame="none"
      transparent
      shadow={false}
      level="floating"
      workspaces="all"
      activate={false}
      focusable
      closeOnBlur={false}
      closeOnEscape={false}
      onFocusChange={(e) => {
        const d = draft();
        if (!e.focused && picking() && d && screenAt(screens(), center(d.rect)).id === s.id) reclaimKeyboard(id, s.frame, d);
      }}
      closeOnPress={false}
      open={picking() || !!ghost() || !!landing()}
      pointerEvents={picking() ? "auto" : "none"}
      defaultPosition={{ x: s.frame.x, y: s.frame.y }}
      defaultSize={{ width: s.frame.w, height: s.frame.h }}
    >
      <Origin.Provider value={() => ({ x: s.frame.x, y: s.frame.y })}>
        <StageLayer screen={s} />
      </Origin.Provider>
    </Window>
  );
}

// 显示器的编号与范围变了才重建拾取层。程序坞、菜单栏显隐只改可见区：重建会丢掉拖到一半的框，
// 所以可见区改从 live 现读（在界面的响应式表达式里读，跟着更新）
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
const layout = computed(() => screens(), {
  equals: (a, b) => !!a && a.length === b.length && a.every((s, i) => s.id === b[i]!.id && sameRect(s.frame, b[i]!.frame)),
});
const live = (s: Screen): Screen => ({
  ...s,
  get visible() {
    return screens().find((x) => x.id === s.id)?.visible ?? s.visible;
  },
});

export function Stages() {
  return <>{layout().map((s) => <StageWindow screen={live(s)} />)}</>;
}
