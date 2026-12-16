/**
 * [INPUT]: 依赖 dock 的落点、展开朝向与按压、pick 的开始 / 退出 / 文字开关 / 撤销、snip 的开始截图、projects 的当前项目、新建、复制与件数跳动、
 *           ui 的面板与审阅下拉开关、prefs 的快捷键（提示里写现在的键，未设置不写）、self 的部件登记、geometry 的把手排布，design 的玻璃珠、状态按钮、提示与件数角标，
 *           NSH 的 Window、keymap、effect、signal、createMotion、LayoutAnimation。
 * [OUTPUT]: 提供 HandleWindow（常驻的把手窗口）、HandleBody（把手与按压换算，预览直接铺用）、Pill（把手本身，
 *           Stage 拿它画拖动影子，open 时是展开的样子，width 给收起途中的宽度，side 指定朝向，hop 时换朝向跳一下）、Morph（被边缘吸住时从胶囊变成细条的影子）、Tab（贴边细条，角上时贴墙的角不圆）、expanded（是否展开），holdHandle / collapseSoon（审阅下拉借用的停留计时），handOff / newGroup / toggleHistory（交出去（复制成功即退出拾取）、新建组、历史：按钮与全局快捷键共用）。
 * [POS]: Mark 唯一常驻屏幕的东西：一颗可拖的玻璃珠。收起时只有抓手与朱红的「标注」（角上是件数）；
 *        悬停朝有空的一侧弹开：标注、文字、截图 | 交出去、新建组、历史、撤销、审阅箭头。指针离开稍等再收起；
 *        审阅下拉开着时，指针在把手与下拉之间来回不收，两处都离开才一起收。没有系统菜单，提示是自绘的。
 *        拖到屏幕边缘收成细条，点细条或把它拖出来即复原。展开时直接拖走，影子按 spring-soft 收起；拖完落定时指针还在把手上
 *        不立刻展开：离开再回来，或在把手上挪过 MOVE 再停够 linger 才展开（窗口挪到指针下时系统补的离开、移动不算）。拾取中只有按钮接指针，抓手与空白透给拾取层，把手自己也能被批注。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { computed, createMotion, effect, keymap, LayoutAnimation, reduceMotion, signal, untracked, View } from "nsh";
import { Window } from "nsh/desktop";
import { Badge, badgeWidth, C, CountBadge, glass, Group, Icon, layoutSpring, M, material, physics, R, Separator, SP, Tip, Toggle, ToolButton, Z } from "./design";
import {
  cancelPress,
  dock,
  frameOf,
  hidden,
  insetOf,
  landing,
  moveTo,
  poppedFrom,
  popOut,
  pressAt,
  releaseAt,
  settled,
  shapeOf,
  wasDragged,
} from "./dock";
import { HANDLE, MOVE, OPEN, PILL, SLOT, TAB, type Edge, type Side } from "./geometry";
import { createHop } from "./hop";
import type { Point } from "./os";
import { picking, start, stop, textOn, toggleText, undo } from "./pick";
import { copyPrompt, createProject, currentProject, lastMade, savedTick } from "./projects";
import { Origin, part } from "./self";
import { keyLabel } from "./prefs";
import { startSnip } from "./snip";
import { closeLibrary, closeReview, library, notify, openLibrary, openReview, review, reviewEdit, UNDO } from "./ui";


// ---- 展开与收起：指针进来就弹开，离开后等 linger 再收，边缘来回不闪 ----
// 审阅下拉跟着把手收：拾取中（快捷键开始时留着供批注）或正在改一条时不收
export const expanded = signal(false);
let linger: number | undefined;
function setOpen(next: boolean) {
  clearTimeout(linger);
  if (!next && !picking() && reviewEdit() === null) closeReview();
  if (expanded() === next) return;
  const spring = layoutSpring("soft");
  if (spring) LayoutAnimation.configureNext(spring);
  expanded.set(next);
  if (!next) tip.set(null);
}
const expand = () => setOpen(true);
export const collapseSoon = () => {
  clearTimeout(linger);
  linger = setTimeout(() => setOpen(false), M.linger);
};
// 指针进了审阅下拉：把手与下拉算一处，不收
export const holdHandle = () => clearTimeout(linger);

// ---- 提示：指针在按钮上停 tip 这么久才出，离开或按下即收 ----
type TipKey = "mark" | "text" | "snip" | "handoff" | "newGroup" | "history" | "undo" | "review";
const tip = signal<TipKey | null>(null);
let tipTimer: number | undefined;
const hint = (key: TipKey) => (inside: boolean) => {
  clearTimeout(tipTimer);
  if (inside) tipTimer = setTimeout(() => tip.set(key), M.tip);
  else if (tip() === key) tip.set(null);
};
// 按钮在排布里的位置：SLOT 是各按钮中心离抓手那一端的距离
const ORDER: TipKey[] = ["mark", "text", "snip", "handoff", "newGroup", "history", "undo", "review"];
const slotOf = (key: TipKey) => SLOT[ORDER.indexOf(key)]!;
function tipText(key: TipKey): { label: string; keys?: string } {
  const project = currentProject();
  switch (key) {
    case "mark":
      return picking() ? { label: "退出标注", keys: "Esc" } : { label: "标注", keys: keyLabel("start") };
    case "text":
      return { label: textOn() ? "文字 · 开：拖动框文字" : "文字：拖动改为框文字", keys: keyLabel("textMark") || undefined };
    case "snip":
      return { label: "截图 · 标注、复制、钉在屏上", keys: keyLabel("shot") || undefined };
    case "handoff":
      return { label: project?.items ? `交出去 · 复制 ${project.items} 条的提示词` : "交出去 · 还没有批注", keys: keyLabel("handOff") || undefined };
    case "newGroup":
      return { label: "新建组", keys: keyLabel("newGroup") || undefined };
    case "history":
      return { label: "历史 · 当前组与全部项目", keys: keyLabel("library") || undefined };
    case "undo":
      return lastMade() ? { label: `撤销第 ${lastMade()!.n} 条`, keys: keymap.label(UNDO) } : { label: "撤销 · 这次还没记下" };
    case "review":
      return project?.items ? { label: `审阅 · 当前组 ${project.items} 条` } : { label: "审阅 · 当前组还没有批注" };
  }
}

// 「交出去」复制成功后亮一下对勾，并退出拾取：这一组交出去了，不用再按一次 Esc
const copied = signal(false);
export async function handOff() {
  const project = currentProject();
  if (!project?.items) return notify("还没有批注可以交出去");
  if (!(await copyPrompt(project.path))) return;
  stop();
  copied.set(true);
  setTimeout(() => copied.set(false), M.confirm);
}
export function newGroup() {
  const made = createProject();
  if (made) notify(`新建组「${made.name}」，之后的批注记在这里`);
}
// 历史：直接打开当前组的文件夹页（左上角可回到全部项目）；没有当前组时打开项目列表
export const toggleHistory = () => (library() ? closeLibrary() : openLibrary(currentProject()?.path));
// 审阅：在把手下方列出当前组。拾取中下拉不接指针，所以先退出拾取再打开
function toggleReview() {
  if (review()) return closeReview();
  if (picking()) stop();
  closeLibrary();
  openReview();
}
// 拖过就不算点：把手上的每个按钮都先问一句
const tap = (action: () => void) => () => {
  if (wasDragged()) return;
  clearTimeout(tipTimer);
  tip.set(null);
  action();
};

// 两列三行小点：一眼看出这里能抓着拖
function Grip() {
  const ref = part("Grip", "抓手");
  const dot = { width: 2, height: 2, borderRadius: R.dot, backgroundColor: C.faint };
  return (
    <View
      ref={ref}
      testID="grip"
      style={{ width: HANDLE.grip, height: 14, flexDirection: "row", flexWrap: "wrap", columnGap: 2, alignContent: "space-between", pointerEvents: "none" }}
    >
      {[0, 1, 2, 3, 4, 5].map(() => (
        <View style={dot} />
      ))}
    </View>
  );
}

// 从细条点出来：朝离开边缘的方向滑出 20pt 并淡入，说明它是从那条边上出来的
function popMotion(edge: Edge | undefined) {
  if (!edge || reduceMotion()) return {};
  const d = 20;
  const from = { left: [-d, 0], right: [d, 0], top: [0, -d], bottom: [0, d] }[edge];
  return createMotion({
    enter: { keyframes: { opacity: [0, 1], translateX: [from[0]!, 0], translateY: [from[1]!, 0], scale: [0.92, 1] }, spring: physics("soft") },
  }).style;
}

// 件数角标：贴在按钮右上角，左边缘钉在图标右边缘，字多了只往右长，压不到图标。
// 朝左展开时排布是镜像的（按钮离右端 slot），仍按同一个左边缘摆，用 right 换算。
// 只建一次：展开、收起只换位置，不重建（免得每次都丢下一批动画值）。拖动的影子用不动的 Badge
function CornerCount(p: { slot: number; reverse: boolean; hidden: boolean; ghost?: boolean }) {
  const count = () => currentProject()?.items ?? 0;
  const has = computed(() => count() > 0);
  const at = () => (p.reverse ? { right: p.slot - Z.icon / 2 - badgeWidth(count()) } : { left: p.slot + Z.icon / 2 });
  return (
    <>
      {has() ? (
        <View style={{ position: "absolute", top: 1, ...at(), opacity: p.hidden ? 0 : 1, pointerEvents: "none" }}>
          {p.ghost ? <Badge n={count()} size={Z.badge} /> : <CountBadge n={count()} pulse={savedTick()} id="count" />}
        </View>
      ) : null}
    </>
  );
}

// ghost：拖动的影子（Stage 画）；open：影子是不是展开的样子（从展开的把手起拖的第一帧，随后收起）
// side：画成哪个朝向（影子与落定动画按影子的朝向，不按把手现在的）；hop：换朝向时笔与抓手跳一下（只给拖动的影子）
export function Pill(p: { ghost?: boolean; open?: boolean; width?: number; from?: Edge; side?: Side; hop?: boolean }) {
  const ref = part("Pill", "把手");
  const markRef = part("Pill.mark", "标注按钮");
  const textRef = part("Pill.text", "文字开关");
  const snipRef = part("Pill.snip", "截图按钮");
  const handoffRef = part("Pill.handoff", "交出去");
  const newRef = part("Pill.newGroup", "新建组");
  const historyRef = part("Pill.history", "历史");
  const undoRef = part("Pill.undo", "撤销");
  const reviewRef = part("Pill.review", "审阅当前组");
  const motion = popMotion(p.from);
  const open = () => (p.ghost ? !!p.open : expanded());
  const side = (): Side => p.side ?? shapeOf(dock())?.side ?? "right";
  const reverse = () => side() === "left";
  // 换边一跳：排布立刻镜像，原生动画值从旧位置把笔与抓手带到新位置；外框不动
  const hop = p.hop ? createHop() : null;
  if (hop) {
    let last = untracked(side);
    effect(() => {
      const s = side();
      if (s !== last) untracked(() => hop.flip());
      last = s;
    });
  }
  const hopped = () => (hop ? hop.style(side()) : null);
  const count = () => currentProject()?.items ?? 0;
  const pad = () => (reverse() ? { paddingRight: HANDLE.padStart, paddingLeft: HANDLE.padEnd } : { paddingLeft: HANDLE.padStart, paddingRight: HANDLE.padEnd });
  return (
    <View
      ref={ref}
      testID={p.ghost ? "ghost-pill" : undefined}
      style={{
        ...motion,
        // 拾取中只有按钮接指针，抓手与空白透给下面的拾取层，把手自己也能被选中批注
        pointerEvents: picking() && !p.ghost ? "box-none" : "auto",
        width: p.width ?? (open() ? OPEN.w : PILL.w),
        height: PILL.h,
        cursor: p.ghost ? "grabbing" : "grab",
      }}
    >
      {/* 底：玻璃珠。单独一层，阴影不被下面的裁剪切掉 */}
      <View
        macos={material.macos}
        windows={material.windows}
        style={{ ...glass(R.pill), position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}
      />
      {/* 内容：裁在胶囊里，展开时按钮随宽度露出来 */}
      <View
        style={{
          ...pad(),
          position: "absolute",
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          borderRadius: R.pill,
          overflow: "hidden",
          flexDirection: reverse() ? "row-reverse" : "row",
          alignItems: "center",
          gap: HANDLE.gripGap,
          pointerEvents: "box-none",
        }}
      >
        <View style={hopped()?.grip}>
          <Grip />
        </View>
        <Group reverse={reverse()}>
          <View style={hopped()?.pen}>
            <ToolButton
              id="pick"
              nodeRef={markRef}
              name="pen"
              label={picking() ? "退出标注 · Esc" : "标注"}
              round
              on={picking()}
              strong
              color={picking() ? C.inverse : C.mark}
              onHover={hint("mark")}
              action={tap(() => (picking() ? stop() : void start()))}
            />
          </View>
          {open() ? (
            <Toggle
              id="textToggle"
              nodeRef={textRef}
              name="text"
              label="文字"
              round
              on={textOn()}
              onHover={hint("text")}
              action={tap(toggleText)}
            />
          ) : null}
          {open() ? (
            <ToolButton id="snip" nodeRef={snipRef} name="crop" label="截图" round onHover={hint("snip")} action={tap(() => void startSnip())} />
          ) : null}
        </Group>
        {open() ? <Separator vertical length={18} /> : null}
        {open() ? (
          <Group reverse={reverse()}>
            <ToolButton
              id="handoff"
              nodeRef={handoffRef}
              name={copied() ? "check" : "send"}
              label={copied() ? "已复制" : "交出去"}
              round
              color={copied() ? C.success : undefined}
              disabled={!count()}
              onHover={hint("handoff")}
              action={tap(() => void handOff())}
            />
            <ToolButton id="newGroup" nodeRef={newRef} name="folderPlus" label="新建组" round onHover={hint("newGroup")} action={tap(newGroup)} />
            <ToolButton
              id="history"
              nodeRef={historyRef}
              name="history"
              label="历史"
              round
              on={!!library()}
              onHover={hint("history")}
              action={tap(toggleHistory)}
            />
            <ToolButton
              id="undo"
              nodeRef={undoRef}
              name="undo"
              label="撤销"
              round
              disabled={!lastMade()}
              onHover={hint("undo")}
              action={tap(undo)}
            />
            <ToolButton
              id="review"
              nodeRef={reviewRef}
              name="chevronDown"
              label="审阅当前组"
              round
              size={HANDLE.review}
              on={review()}
              onHover={hint("review")}
              action={tap(toggleReview)}
            />
          </Group>
        ) : null}
      </View>
      {/* 件数：收起时在标注角上，展开时挪到交出去角上；拾取中标注是实底，不压角标 */}
      <CornerCount
        slot={slotOf(open() ? "handoff" : "mark")}
        reverse={reverse()}
        hidden={picking() && !open()}
        ghost={p.ghost}
      />
    </View>
  );
}

// 自绘提示：贴在按钮下方（底下放不下就上方），水平对准按钮中心
function HandleTip(p: { which: TipKey }) {
  const ref = part("HandleTip", "按钮提示");
  const shape = () => shapeOf(dock())!;
  const slot = () => slotOf(p.which);
  // 以按钮中心为轴、两边对称的一块：提示在里面居中，宽不出窗口
  const half = () => Math.min(slot() + 20, OPEN.w + 20 - slot(), 130);
  const side = () => (shape().side === "left" ? { right: slot() - half() } : { left: slot() - half() });
  const text = () => tipText(p.which);
  return (
    <View
      ref={ref}
      style={{
        ...side(),
        position: "absolute",
        width: 2 * half(),
        alignItems: "center",
        pointerEvents: "none",
        ...(shape().below ? { top: PILL.h + SP.s8 - 2 } : { bottom: PILL.h + SP.s8 - 2 }),
      }}
    >
      <Tip id="tip" label={text().label} keys={text().keys} from={shape().below ? -1 : 1} />
    </View>
  );
}

// 四个角的圆角：贴着墙（edge，角上另有 corner）的那两个角按 k 收成直角，其余收到 inner。k = 0 时四角都是胶囊的圆
const PILL_R = PILL.h / 2;
function radii(edge: Edge, corner: Edge | undefined, inner: number, k: number, kc = k) {
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const walls = (c: "TopLeft" | "TopRight" | "BottomLeft" | "BottomRight") => {
    const sides: Edge[] = [c.startsWith("Top") ? "top" : "bottom", c.endsWith("Left") ? "left" : "right"];
    if (sides.includes(edge)) return lerp(PILL_R, 0, k);
    if (corner && sides.includes(corner)) return lerp(lerp(PILL_R, inner, k), 0, kc);
    return lerp(PILL_R, inner, k);
  };
  return {
    borderTopLeftRadius: walls("TopLeft"),
    borderTopRightRadius: walls("TopRight"),
    borderBottomLeftRadius: walls("BottomLeft"),
    borderBottomRightRadius: walls("BottomRight"),
  };
}

// 拖动中被边缘吸住的影子：按吸到几成 e 从胶囊变成细条（大小由 Stage 给），胶囊的内容淡出、细条的朱红短线淡入。
// 落定时 Stage 用 e = 1 的它从松手处滑到细条的位置，再换成真的细条
export function Morph(p: { w: number; h: number; edge: Edge; e: number; corner?: Edge; ec?: number }) {
  const vertical = p.edge === "left" || p.edge === "right";
  return (
    <View
      testID="morph"
      style={{
        ...glass(R.button),
        ...radii(p.edge, p.corner, R.button, p.e, p.ec ?? 0),
        width: p.w,
        height: p.h,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        pointerEvents: "none",
      }}
    >
      <View style={{ position: "absolute", flexDirection: "row", alignItems: "center", gap: HANDLE.gripGap, opacity: 1 - p.e }}>
        <Grip />
        <Icon name="pen" size={Z.icon} color={C.mark} />
      </View>
      <View
        style={{
          width: vertical ? 2 : 18,
          height: vertical ? 18 : 2,
          borderRadius: R.dot,
          backgroundColor: C.mark,
          opacity: 0.7 * p.e,
        }}
      />
    </View>
  );
}

// 贴边的细条：朱红一道短线，表明 Mark 还在。刚贴上时朝墙压扁一下再弹回
export function Tab(p: { edge: Edge; corner?: Edge }) {
  const ref = part("Tab", "贴边细条");
  const vertical = p.edge === "left" || p.edge === "right";
  const corner = radii(p.edge, p.corner, R.button, 1);
  const squash = createMotion();
  let seen: number | undefined;
  effect(() => {
    const s = settled();
    if (seen !== undefined && s.n !== seen && s.edge === p.edge && !reduceMotion()) {
      // 垂直于墙的方向压薄、沿墙拉长，再按 squish 弹簧回原形
      const along = 1 + (1 - M.squash) / 2;
      squash.scaleX.set(vertical ? M.squash : along);
      squash.scaleY.set(vertical ? along : M.squash);
      void squash.scaleX.spring(1, physics("squish"));
      void squash.scaleY.spring(1, physics("squish"));
    }
    seen = s.n;
  });
  return (
    <View
      ref={ref}
      testID="tab"
      role="button"
      accessibilityLabel="展开 Mark"
      onPress={() => {
        if (!wasDragged()) popOut();
      }}
      style={{
        ...glass(R.button),
        ...squash.style,
        borderRadius: 0,
        ...corner,
        transformOrigin: p.edge,
        width: vertical ? TAB.thick : TAB.long,
        height: vertical ? TAB.long : TAB.thick,
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
      }}
      hoverStyle={{ backgroundColor: C.raised }}
    >
      <View
        style={{
          width: vertical ? 2 : 18,
          height: vertical ? 18 : 2,
          borderRadius: R.dot,
          backgroundColor: C.mark,
          opacity: picking() ? 1 : 0.7,
        }}
      />
    </View>
  );
}

// 拖完落定后的安静期：指针离开再回来才展开；或在把手上动一下（超过 MOVE）再停够 linger。
// 落定前后窗口挪到指针下，系统会补「离开」「移动」：只有指针在落定后的把手上出现过，离开才算数；
// 第一次移动只记下指针在哪（窗口挪过来时指针没动），之后挪开 MOVE 才算真动了
let quiet = false;
let quietSeen = false;
let quietAt: Point | null = null;
let quietTimer: number | undefined;
function wake() {
  quietTimer = undefined;
  if (!quiet || hidden()) return;
  quiet = false;
  if (!dock().edge) expand();
}

// 把手窗口的内容。offset 是这个窗口左上角在触摸坐标里的位置：真窗口里为 0，预览里为把手窗口的全局位置
export function HandleBody(p: { offset?: Point }) {
  const o = () => p.offset ?? { x: 0, y: 0 };
  const at = (e: { pageX: number; pageY: number }) => ({ x: e.pageX - o().x, y: e.pageY - o().y });
  // 贴哪条边单独算：浮着挪位置时把手不重建
  const edge = computed(() => dock().edge);
  const width = () => (dock().edge ? dock().rect.w : expanded() ? OPEN.w : PILL.w);
  // 朝左展开时右端（抓手）钉住不动，左边往外长
  const left = () => o().x + insetOf(dock()).left - (shapeOf(dock())?.side === "left" ? width() - PILL.w : 0);
  // 松手落定时收起（影子早已收起），落定后指针还在把手上也先不展开：离开再回来，或停够 linger 才展开
  effect(() => {
    if (!landing()) return;
    clearTimeout(linger);
    tip.set(null);
    expanded.set(false);
    closeReview();
    quiet = true;
    quietSeen = false;
    quietAt = null;
  });
  // 落定后晃一下：沿刚才移动的方向拉长一点，按 squish 弹簧回原形
  const wobble = createMotion();
  let seen: number | undefined;
  effect(() => {
    const s = settled();
    if (seen !== undefined && s.n !== seen && !s.edge && !reduceMotion()) {
      const along = Math.abs(s.vx) >= Math.abs(s.vy);
      const k = M.stretch * 0.8;
      wobble.scaleX.set(along ? 1 + k : 1 - k / 2);
      wobble.scaleY.set(along ? 1 - k / 2 : 1 + k);
      void wobble.scaleX.spring(1, physics("squish"));
      void wobble.scaleY.spring(1, physics("squish"));
    }
    seen = s.n;
  });
  return (
    <View
      testID="handle"
      style={{
        position: "absolute",
        left: left(),
        top: o().y + insetOf(dock()).top,
        width: width(),
        height: dock().rect.h,
        opacity: hidden() ? 0 : 1,
        pointerEvents: picking() ? "box-none" : "auto",
      }}
      onMouseEnter={() => {
        if (quiet && !landing()) quietSeen = true;
        if (!dock().edge && !hidden() && !quiet) expand();
      }}
      // 刚拖完落定、指针还停在把手上：不立刻展开，停够 linger 再展开（按着键拖动时不展开）
      onMouseMove={(e) => {
        if (quiet && !landing()) quietSeen = true;
        if (!expanded() && !e.pressedButton && !dock().edge && !hidden()) {
          if (!quiet) expand();
          else if (!quietAt) quietAt = e.pagePosition;
          else if (quietTimer === undefined && Math.hypot(e.pagePosition.x - quietAt.x, e.pagePosition.y - quietAt.y) >= MOVE) quietTimer = setTimeout(wake, M.linger);
        } else clearTimeout(linger);
      }}
      onMouseLeave={() => {
        if (quietSeen) quiet = false;
        clearTimeout(quietTimer);
        quietTimer = undefined;
        collapseSoon();
      }}
      onTouchStart={(e) => pressAt(at(e), expanded())}
      onTouchMove={(e) => moveTo(at(e))}
      onTouchEnd={(e) => releaseAt(at(e))}
      onTouchCancel={cancelPress}
    >
      <View style={{ ...wobble.style, flex: 1, pointerEvents: "box-none" }}>
        {edge() ? <Tab edge={edge()!} corner={dock().corner} /> : <Pill from={poppedFrom()} />}
      </View>
      {/* 审阅下拉开着时不出提示：提示与下拉同在把手下方 */}
      {tip() && !review() && !dock().edge && !hidden() ? <HandleTip which={tip()!} /> : null}
    </View>
  );
}

export function HandleWindow() {
  // 落点变了才移窗；按下期间 dock 不变，所以窗口不会在手指下移动；展开也不移窗（窗口早按展开留好了大小）
  effect(() => {
    const f = frameOf(dock());
    Window.get("handle")?.setBounds({ origin: { x: f.x, y: f.y }, size: { width: f.w, height: f.h } });
  });
  const f = frameOf(dock());
  return (
    <Window
      id="handle"
      kind="popup"
      title="Mark"
      frame="none"
      transparent
      shadow={false}
      level="aboveDock"
      workspaces="all"
      activate={false}
      focusable={false}
      closeOnBlur={false}
      closeOnEscape={false}
      closeOnPress={false}
      pointerEvents="box-none"
      defaultPosition={{ x: f.x, y: f.y }}
      defaultSize={{ width: f.w, height: f.h }}
    >
      <Origin.Provider value={() => frameOf(dock())}>
        <View style={{ flex: 1, pointerEvents: "box-none" }}>
          <HandleBody />
        </View>
      </Origin.Provider>
    </Window>
  );
}
