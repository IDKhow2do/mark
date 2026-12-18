/**
 * [INPUT]: 依赖 pick 的草稿、批注文字、空回车的提醒 nudge 与确认动作，geometry 的 anchorNear，prompt 的 describe，
 *           design 的纸面、图标与打字手感（inkCaret、sendPop），self 的部件登记，talk 的按住说话状态，attach 的图片指代与原子编辑，Attachments 的缩略图，NSH Image / View / Text / signal 与 nsh/base 的 Input。
 * [OUTPUT]: 提供 Composer：贴着框出现的输入框，COMPOSER 尺寸常量，composerSize（随行数长高后的尺寸）。
 * [POS]: Stage 里的就地输入。Windows 单击时跟随点击处，其余跟随框：框下边外侧，放不下去上边外侧，都放不下（几乎整屏）进框里右下角；
 *        始终留在本屏可见区内。回车记下，⇧回车换行，最多长到 8 行，再多就在框里滚动。
 *        粘贴图片：这条立刻记下，光标处插入「[图片 #k]」（删到它整块删掉），输入框下方一排缩略图（悬停出 ×，点开看大图），框跟着长高。
 *        从截图来的一条（截图里点「批注」）：下方是截下的图（带画的标注），不出「读文字」；不写字回车也记下（记作「见图」）。
 *        按住说话时标题行换成「正在听… 松开 ⌃ 结束」与波形，听到的字直接进输入框；没听成时那一行写原因。
 *        打字的手感与 Looper 输入框一样：系统光标换成 design 的 inkCaret（朱红墨线，弹簧滑过去、身后一抹淡墨、停手才呼吸）；
 *        还得写一句才能记时记下键是淡的，写上第一个字它变朱红并弹一下（sendPop）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { Image, signal, Text, View, type InputRef } from "nsh";
import { Input } from "nsh/base";
import { imageNo, keepAtomic, tokenOf } from "./attach";
import { Attachments, hasUndo } from "./Attachments";
import { C, ease, enter, F, Icon, inkCaret, material, paper, R, S, sendPop, SP, T, Z, type Glyph } from "./design";
import { anchorNear, composerAnchor, toLocal, type Screen } from "./geometry";
import { draft, needsWords, nudge, pasteShot, readArea, save, say, type Draft } from "./pick";
import { describe } from "./prompt";
import { part } from "./self";
import { talk, talkKey } from "./talk";

// h：一行时的高度；line：一行字高；lines：最多长到几行
export const COMPOSER = { w: 340, h: 86, quote: 30, line: 20, lines: 8 };
const GLYPH: Record<Draft["kind"], Glyph> = { element: "element", area: "area", point: "point", text: "text" };
// 输入框里文字的高度（随打字变化），换一条草稿时回到一行
const textHeight = signal<number>(COMPOSER.line);
// 粘贴过图（或刚去掉一张、还能撤销）时，输入框下方多一排缩略图
// 从截图来的一条：截下的图（带画的标注）也在这一排
const showsImages = (d: Draft) => !!d.picture || !!d.images?.length || (!!d.saved && hasUndo(d.saved.path, d.saved.n));
const extra = (d: Draft) => (d.kind === "text" ? COMPOSER.quote : 0) + (showsImages(d) ? Z.thumb + SP.s8 : 0);
const inputHeight = (h: number) => Math.min(Math.max(h, COMPOSER.line), COMPOSER.line * COMPOSER.lines) + 10;
// 现在的尺寸与最高时的高度（按最高与一行时的高度选放在框的哪一边，长高时不换边）
export const composerSize = (d: Draft, text = textHeight()) => ({ w: COMPOSER.w, h: COMPOSER.h - 30 + inputHeight(text) + extra(d) });
const tallest = (d: Draft) => COMPOSER.h - 30 + inputHeight(Infinity) + extra(d);

export function Composer(p: { screen: Screen }) {
  const ref = part("Composer", "就地输入框");
  const d = () => draft()!;
  let input: InputRef | undefined;
  textHeight.set(COMPOSER.line);
  const size = () => composerSize(d());
  const anchor = () => composerAnchor(d().rect, d().click);
  const at = () => toLocal({ ...anchorNear(anchor(), size(), p.screen.visible, tallest(d()), composerSize(d(), 0).h), ...size() }, p.screen);
  // 从目标一侧浮出：在目标下方就从上往下落 4pt，同时由 0.97 放大到 1
  const motion = enter(anchor().y > at().y + p.screen.frame.y ? 4 : -4, 0.97);
  // 打字的手感（与 Looper 输入框同一套）：自己画的墨线光标；能记下了记下键弹一下，之前是淡的
  const ink = inkCaret(C.mark);
  const pop = sendPop();
  const ready = () => !needsWords(d()) || !!say().trim();
  return (
    <View
      ref={ref}
      testID="composer"
      macos={material.macos}
      windows={material.windows}
      style={{
        ...paper(R.card, S.dialog),
        ...motion,
        position: "absolute",
        left: at().x,
        top: at().y,
        width: size().w,
        height: size().h,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 8,
      }}
    >
      {talk() ? <Listening /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 18, display: talk() ? "none" : "flex" }}>
        <Icon name={GLYPH[d().kind]} size={13} color={C.mark} />
        <Text testID="target" style={{ fontFamily: F.ui, fontSize: T.caption, color: C.sub, numberOfLines: 1, flex: 1 }}>
          {d().kind === "text" ? "文字" : describe(d())}
        </Text>
        {d().kind === "area" && !d().saved && !d().picture ? (
          <View testID="readText" onPress={readArea} tooltip="其实是要框文字" style={{ cursor: "pointer" }}>
            <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.mark }}>读文字</Text>
          </View>
        ) : null}
      </View>
      {d().kind === "text" ? (
        <View style={{ backgroundColor: C.raised, borderRadius: R.xs, paddingHorizontal: 8, height: 24, justifyContent: "center" }}>
          <Text testID="quote" style={{ fontFamily: F.ui, fontSize: T.caption, color: C.ink, numberOfLines: 1 }}>
            {(d().text ?? "").replace(/\s+/g, " ")}
          </Text>
        </View>
      ) : null}
      <View
        style={{
          flexDirection: "row",
          alignItems: "flex-end",
          gap: 8,
          height: inputHeight(textHeight()) + 4,
          paddingBottom: 2,
          borderRadius: R.input - 2,
          borderWidth: 1,
          borderColor: nudge() ? C.mark : C.lineStrong,
          backgroundColor: C.paper,
          paddingLeft: 10,
          paddingRight: 3,
        }}
      >
        <View style={{ flex: 1, position: "relative", height: inputHeight(textHeight()) }}>
        <Input
          ref={(r) => (input = r)}
          testID="note"
          caret={false}
          onCaretMove={(e) => ink.move(e.bounds)}
          onFocus={ink.focus}
          onBlur={ink.blur}
          autoFocus
          multiline
          submitBehavior="submit"
          value={say()}
          placeholder={nudge() ? "先写一句要改什么，Esc 放弃这条" : d().kind === "text" ? "要改什么？回车记下" : "要改什么？回车记下，⇧回车换行"}
          onChange={(e) => {
            // 「[图片 #k]」是一整块：删到它就整块删，往它中间打字挪到它后面
            const kept = keepAtomic(say(), e.value);
            const was = ready();
            say.set(kept.value);
            pop.typed(was, ready());
            if (kept.caret !== undefined) queueMicrotask(() => input?.setSelection(kept.caret!));
            nudge.set(false);
          }}
          onContentSizeChange={(e) => textHeight.set(e.size.height)}
          onPaste={(e) => {
            // 粘贴图片 = 现在就记下这条（拿到编号），图存成 shots/NNN-paste[-k].png，光标处插入「[图片 #k]」，输入框留着接着写；文字照常插入
            if (e.files.some((f) => f.type.startsWith("image/")))
              void pasteShot().then((shot) => shot && input?.insertText(tokenOf(imageNo(shot))));
          }}
          onSubmit={save}
          style={{
            width: "100%",
            height: inputHeight(textHeight()),
            lineHeight: COMPOSER.line,
            fontFamily: F.ui,
            fontSize: T.base,
            color: C.ink,
            placeholderColor: C.faint,
          }}
        />
        {ink.view}
        </View>
        <View style={{ transform: [{ scale: pop.scale }] }}>
        <View
          testID="save"
          role="button"
          accessibilityLabel={ready() ? "记下 · 回车" : "先写一句再记下"}
          tooltip={ready() ? "记下 · 回车" : "先写一句再记下"}
          onPress={save}
          style={{
            ...ease(),
            width: 28,
            height: 28,
            borderRadius: R.button - 3,
            backgroundColor: ready() ? C.mark : C.raised,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
          hoverStyle={ready() ? { backgroundColor: C.markHover } : undefined}
          activeStyle={{ transform: "scale(0.94)" }}
        >
          <Icon name="check" size={15} color={ready() ? C.inverse : C.faint} />
        </View>
        </View>
      </View>
      {d().picture ? (
        <Image
          testID="composer-picture"
          accessibilityLabel="截下的图"
          src={"file://" + d().picture}
          style={{ width: Z.thumb * 1.6, height: Z.thumb, borderRadius: R.xs, borderWidth: 1, borderColor: C.line, objectFit: "contain", backgroundColor: C.raised }}
        />
      ) : null}
      {d().saved && showsImages(d()) && !d().picture ? (
        <Attachments
          path={d().saved!.path}
          n={d().saved!.n}
          shots={d().images ?? []}
          host="stage"
          text={{ get: say, set: (v) => say.set(v) }}
          onRemoved={(shot) => draft() && draft.set({ ...draft()!, images: (draft()!.images ?? []).filter((s) => s !== shot) })}
          onRestored={(shot) => draft() && draft.set({ ...draft()!, images: [...(draft()!.images ?? []), shot] })}
        />
      ) : null}
    </View>
  );
}

// 按住说话时顶上一行：正在听（麦克风、波形、松开哪个键），或没听成的那句话（去哪开授权）
function Listening() {
  const now = talk()!;
  return (
    <View testID="listening" style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 18 }}>
      <Icon name="mic" size={13} color={C.mark} />
      {now.listening ? (
        <>
          <Text style={{ fontFamily: F.ui, fontSize: T.caption, color: C.mark, flex: 1, numberOfLines: 1 }}>{`正在听… 松开 ${talkKey()} 结束`}</Text>
          <Wave levels={now.levels} />
        </>
      ) : (
        <Text testID="talk-error" style={{ fontFamily: F.ui, fontSize: T.caption, color: C.mark, flex: 1, numberOfLines: 1 }}>
          {now.error}
        </Text>
      )}
    </View>
  );
}
// 波形：最近几格响度，每格一根竖条，静音时是一排小点
const WAVE = { bar: 2, gap: 2, rest: 3, tall: 14 };
function Wave(p: { levels: number[] }) {
  return (
    <View testID="wave" style={{ flexDirection: "row", alignItems: "center", gap: WAVE.gap, height: WAVE.tall }}>
      {p.levels.map((l) => (
        <View
          style={{
            ...ease(),
            width: WAVE.bar,
            height: WAVE.rest + (WAVE.tall - WAVE.rest) * Math.max(0, Math.min(1, l)),
            borderRadius: R.pill,
            backgroundColor: C.mark,
          }}
        />
      ))}
    </View>
  );
}
