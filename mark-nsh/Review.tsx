/**
 * [INPUT]: 依赖 projects 的当前组、批注读取与 editSay / removeItem / attachPaste，prompt 的 describe，dock 的把手位置、展开范围与屏幕，
 *           attach 的图片指代与原子编辑、Attachments 的看大图，geometry 的 dropAt，Handle 的停留计时（holdHandle / collapseSoon），ui 的审阅下拉与面板开关，prefs 的 openSettings（顶行右边的齿轮，update 的 hasUpdate 时齿轮上一个小点），
 *           self 的部件登记，design 的纸面、状态按钮与变量，NSH Window / Scroll / Input / createMotion。
 * [OUTPUT]: 提供 ReviewWindow（审阅下拉窗口）、ReviewPanel（下拉本身，预览直接铺用）、reviewBox（下拉的全局位置与大小）
 *           与 escapeReview（Esc 先退改字，再收下拉）。
 * [POS]: 把手上的「审阅」：不开整个面板，在把手下方（贴底时上方）列出当前组的批注，新的在上；右上角有设置与关闭（×，同 Esc）。
 *        悬停一行出改字与删除（删除点两次确认，同面板）；点一行打开面板的文件夹页并指到那一条，点缩略图看大图。
 *        改字时粘贴图片挂到这条并在光标处插入「[图片 #k]」（整块删）。行高固定，不在行里列一排缩略图。
 *        数据与改动全走 projects.ts，不加系统接口。指针在把手与下拉之间算一处，都离开才收；Esc、点别处也收。
 *        它是不激活应用的面板：打开即拿键盘，前台仍是原应用，收起后不用点回去。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { computed, createMotion, effect, Image, keymap, reduceMotion, Scroll, signal, Text, untracked, View, type InputRef } from "nsh";
import { imageNo, keepAtomic, pastedOf, tokenOf } from "./attach";
import { openViewer, viewing } from "./Attachments";
import { hasUpdate } from "./update";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { Badge, C, Dot, F, Icon, Label, material, paper, physics, R, S, Separator, SP, T, ToolButton, Z, type Glyph } from "./design";
import { dock, openOf, screens, shapeOf } from "./dock";
import { center, dropAt, screenAt } from "./geometry";
import { collapseSoon, holdHandle } from "./Handle";
import type { Item, Rect } from "./os";
import { picking } from "./pick";
import { attachPaste, currentProject, editSay, itemsOf, removeItem } from "./projects";
import { describe } from "./prompt";
import { Origin, part } from "./self";
import { openSettings } from "./prefs";
import { closeReview, openLibrary, PREFS, review, reviewEdit } from "./ui";

// 尺寸：行高固定（话最多两行、下面一行目标），下拉的高度由行数推出，贴底时才能准确地放到把手上方
export const REVIEW = { w: 312, row: 58, rows: 6, head: 20, empty: 36, foot: 28 };
const SHADE = 24; // 窗口四周给阴影留的透明边，不接指针

// 当前组的批注，新的在上
const items = computed(() => {
  const project = currentProject();
  return project ? [...itemsOf(project.path)].sort((a, b) => b.n - a.n) : [];
});
const body = (n: number) => (n ? Math.min(n, REVIEW.rows) * REVIEW.row : REVIEW.empty);
const heightOf = (n: number) => 2 * SP.s8 + REVIEW.head + SP.s4 + body(n) + SP.s4 + 1 + REVIEW.foot;
export function reviewBox(): Rect & { below: boolean } {
  const anchor = openOf(dock());
  const visible = screenAt(screens(), center(anchor)).visible;
  return dropAt(anchor, { w: REVIEW.w, h: heightOf(items().length) }, shapeOf(dock())?.side ?? "right", visible);
}

const draft = signal("");
const armed = signal<number | null>(null); // 再按一次即删除的那条
const over = signal<number | null>(null); // 指针所在的那一行：出改字与删除

export function escapeReview(): boolean {
  if (reviewEdit() !== null) {
    reviewEdit.set(null);
    return true;
  }
  if (!review()) return false;
  closeReview();
  return true;
}

const KIND: Record<Item["kind"], Glyph> = { element: "element", area: "area", point: "point", text: "text", image: "image" };
// 缩略图：先用局部图，其次粘贴的图；点开看的是这两种
const viewable = (i: Item) => [...i.shots.filter((s) => /-crop\.png$/.test(s)), ...pastedOf(i.shots).map((x) => x.shot)];
const thumbOf = (i: Item) => viewable(i)[0];

// 正在改的那条的输入框：同一时刻只有一条在改。粘贴图片在后台，回来时行可能已重建，按这里找当下的输入框
let reviewInput: InputRef | undefined;
function Row(p: { path: string; item: Item }) {
  const ref = part("Review.row", "审阅的一条");
  const n = p.item.n;
  const editing = () => reviewEdit() === n;
  const commit = () => {
    if (!editing()) return;
    editSay(p.path, n, draft());
    reviewEdit.set(null);
  };
  const edit = () => {
    armed.set(null);
    draft.set(p.item.say);
    reviewEdit.set(n);
  };
  // 点一行：打开面板的文件夹页，滚到这一条并标出来
  const openItem = () => {
    if (editing()) return;
    closeReview();
    openLibrary(p.path, n);
  };
  const actions = () => over() === n || armed() === n || editing();
  const shot = thumbOf(p.item);
  return (
    <View
      ref={ref}
      testID={"review-row-" + n}
      role="button"
      accessibilityLabel={`第 ${n} 条`}
      onPress={openItem}
      onMouseEnter={() => over.set(n)}
      onMouseLeave={() => over() === n && over.set(null)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: SP.s8,
        height: REVIEW.row,
        paddingHorizontal: SP.s8 - 2,
        borderRadius: R.button,
        cursor: "pointer",
        backgroundColor: editing() ? C.raised : C.transparent,
      }}
      hoverStyle={{ backgroundColor: C.hover }}
    >
      <Badge n={n} size={18} />
      <Icon name={KIND[p.item.kind]} size={Z.iconSm} color={C.meta} />
      <View style={{ flex: 1, gap: SP.s2 }}>
        {editing() ? (
          <Input
            ref={(r) => (reviewInput = r)}
            testID={"review-say-" + n}
            autoFocus
            value={draft()}
            onChange={(e) => {
              // 「[图片 #k]」是一整块（同就地输入框）
              const kept = keepAtomic(draft(), e.value);
              draft.set(kept.value);
              if (kept.caret !== undefined) queueMicrotask(() => reviewInput?.setSelection(kept.caret!));
            }}
            onPaste={(e) => {
              // 粘贴图片：存进 shots/ 并挂到这条，光标处插入「[图片 #k]」
              if (e.files.some((f) => f.type.startsWith("image/")))
                void attachPaste(p.path, n).then((shot) => shot && reviewInput?.insertText(tokenOf(imageNo(shot))));
            }}
            onSubmit={commit}
            onBlur={commit}
            style={{ fontFamily: F.ui, fontSize: T.sm, color: C.ink, height: Z.controlSm, caretColor: C.mark, borderBottomWidth: 1, borderColor: C.mark }}
          />
        ) : (
          <Text testID={"review-text-" + n} style={{ fontFamily: F.ui, fontSize: T.sm, lineHeight: 17, color: p.item.say ? C.ink : C.faint, numberOfLines: 2 }}>
            {p.item.say ? p.item.say.trim().replace(/\s*\n\s*/g, " ↵ ") : "（没写批注）"}
          </Text>
        )}
        <Label size={T.caption} color={C.meta}>
          {describe(p.item)}
        </Label>
      </View>
      {actions() ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s2 }}>
          {editing() ? (
            <ToolButton id={"review-save-" + n} name="check" label="保存" size={Z.controlSm} color={C.mark} action={commit} />
          ) : (
            <ToolButton id={"review-edit-" + n} name="rename" label="改这一条" size={Z.controlSm} color={C.meta} action={edit} />
          )}
          {armed() === n ? (
            <View
              testID={"review-delete-" + n}
              role="button"
              accessibilityLabel="确认删除"
              onPress={() => (removeItem(p.path, n), armed.set(null))}
              style={{ height: Z.controlSm, justifyContent: "center", paddingHorizontal: SP.s4, cursor: "pointer" }}
            >
              <Label size={T.caption} color={C.danger} weight={T.semibold}>
                删除？
              </Label>
            </View>
          ) : (
            <ToolButton id={"review-delete-" + n} name="trash" label="删除这条" size={Z.controlSm} color={C.meta} action={() => armed.set(n)} />
          )}
        </View>
      ) : shot ? (
        // 点缩略图看大图（这条的细节图与粘贴的图），不进文件夹页
        <View
          testID={"review-thumb-" + n}
          role="button"
          accessibilityLabel="看大图"
          onPress={() => {
            const shots = viewable(p.item);
            openViewer({ path: p.path, shots, index: Math.max(0, shots.indexOf(shot)), host: "window", from: "review" });
          }}
          style={{ cursor: "zoom-in" }}
        >
          <Image src={"file://" + p.path + "/" + shot} style={{ width: 40, height: 28, borderRadius: R.xs, borderWidth: 1, borderColor: C.line, backgroundColor: C.band }} />
        </View>
      ) : null}
    </View>
  );
}

// 从把手那一侧落下：spring-soft，只移 6pt，克制
function drop(below: boolean) {
  if (reduceMotion()) return {};
  return createMotion({
    enter: { keyframes: { opacity: [0, 1], translateY: [below ? -6 : 6, 0] }, spring: physics("soft") },
  }).style;
}

export function ReviewPanel() {
  const ref = part("Review", "审阅下拉");
  const foot = part("Review.folder", "打开文件夹页");
  const motion = drop(reviewBox().below);
  const project = () => currentProject();
  // 收起时清掉悬停与待删状态，下次打开干干净净
  effect(() => {
    if (review()) return;
    armed.set(null);
    over.set(null);
  });
  return (
    <View
      ref={ref}
      testID="review-panel"
      macos={material.macos}
      windows={material.windows}
      onMouseEnter={holdHandle}
      onMouseMove={holdHandle}
      // 正在改一条时指针离开也不收，免得丢字
      onMouseLeave={() => reviewEdit() === null && collapseSoon()}
      style={{ ...paper(R.card, S.dialog), ...motion, width: REVIEW.w, height: heightOf(items().length), padding: SP.s8 }}
    >
      <View style={{ height: REVIEW.head, flexDirection: "row", alignItems: "center", paddingHorizontal: SP.s4 }}>
        <Label size={T.caption} color={C.meta} flex>
          {project() ? `${project()!.name} · ${items().length} 条，新的在上` : "还没有组"}
        </Label>
        <ToolButton
          id="review-settings"
          name="gear"
          label={`设置 ${keymap.label(PREFS)}`}
          tip
          action={() => {
            closeReview();
            openSettings();
          }}
          size={REVIEW.head}
          color={C.meta}
        >
          {hasUpdate() ? <Dot id="review-settings-dot" corner /> : null}
        </ToolButton>
        <ToolButton id="review-close" name="close" label="关闭 Esc" tip action={closeReview} size={REVIEW.head} color={C.meta} />
      </View>
      <View style={{ height: SP.s4 }} />
      {items().length ? (
        <Scroll testID="review-list" style={{ height: body(items().length) }}>
          {items().map((item) => (
            <Row path={project()!.path} item={item} />
          ))}
        </Scroll>
      ) : (
        <View testID="review-empty" style={{ height: REVIEW.empty, justifyContent: "center", paddingHorizontal: SP.s4 }}>
          <Label size={T.caption} color={C.meta}>
            这一组还没有批注，点「标注」开始
          </Label>
        </View>
      )}
      <View style={{ height: SP.s4 }} />
      <Separator />
      <View
        ref={foot}
        testID="review-folder"
        role="button"
        accessibilityLabel="打开文件夹页"
        onPress={() => {
          closeReview();
          openLibrary(project()?.path);
        }}
        style={{ height: REVIEW.foot, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: SP.s4, borderRadius: R.button, cursor: "pointer" }}
        hoverStyle={{ backgroundColor: C.hover }}
      >
        <Icon name="folderOpen" size={Z.iconSm} color={C.mark} />
        <Label size={T.caption} color={C.ink}>
          打开文件夹页
        </Label>
      </View>
    </View>
  );
}

export function ReviewWindow() {
  const frame = () => {
    const b = reviewBox();
    return { x: b.x - SHADE, y: b.y - SHADE, w: b.w + 2 * SHADE, h: b.h + 2 * SHADE };
  };
  // 行数变了（删了一条）或把手挪了：重摆。贴底时下沿钉在把手上方
  effect(() => {
    if (!review()) return;
    const f = frame();
    Window.get("review")?.setBounds({ origin: { x: f.x, y: f.y }, size: { width: f.w, height: f.h } });
  });
  // 打开即拿键盘（Esc、改字），但不激活 Mark：前台与菜单栏仍是原应用，收起后用户直接接着用它。
  // 拿着键盘，点别处时才收得到失焦
  effect(() => {
    if (review() && !picking()) untracked(() => Window.get("review")?.focus());
  });
  const f = frame();
  return (
    <Window
      id="review"
      kind="popup"
      title="Mark 审阅"
      frame="none"
      transparent
      shadow={false}
      level="aboveDock"
      workspaces="all"
      activate={false}
      pointerEvents={picking() ? "none" : "box-none"}
      open={review()}
      onOpenChange={(e) => {
        if (!e.open) closeReview();
      }}
      closeOnBlur={false}
      // 点别处（Mark 失焦）即收；拾取中拾取层拿走焦点时不收，留着供批注
      onFocusChange={(e) => {
        if (!e.focused && !picking() && !viewing()) closeReview();
      }}
      closeOnEscape={false}
      defaultPosition={{ x: f.x, y: f.y }}
      defaultSize={{ width: f.w, height: f.h }}
    >
      <Origin.Provider value={() => ({ x: frame().x, y: frame().y })}>
        <View style={{ flex: 1, padding: SHADE, pointerEvents: "box-none" }}>
          <ReviewPanel />
        </View>
      </Origin.Provider>
    </Window>
  );
}
