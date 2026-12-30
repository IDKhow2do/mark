/**
 * [INPUT]: 依赖 projects 的项目与批注读写、root 的换批注文件夹、after 的拍改后图、pick 的 start、prompt 的 describe、dock 的把手位置与屏幕、
 *           geometry 的 beside、ui 的面板状态、prefs 的快捷键与 openSettings、update 的 hasUpdate（有新版本时齿轮上一个小点）、system 的权限查询、self 的部件登记、design 的组件，NSH Window / Scroll / Input。
 * [OUTPUT]: 提供 LibraryWindow（项目面板窗口）、escapeLibrary（Esc 先退编辑，再关面板）、pasteIntoFolder
 *           （文件夹页里直接粘贴：一张图自成一条）与 RootAskBox（换批注文件夹途中的询问，设置窗口也用）。
 * [POS]: 项目即文件夹的界面：列表页新建、进入、换批注文件夹（点路径或「更改…」，云盘里先提醒，原来有组时问搬不搬；见 root.ts），悬停的行与当前组的行露出复制提示词、在访达中显示（复制以前的组不动当前组）；文件夹页改名、打开文件夹、复制提示词、拍改后图、改 / 删 / 继续添加批注，
 *        拍过改后图的条目改前改后并排（没拍成的写原因），
 *        每条带它的图（细节图，没有就全貌图或概览图，点开看这条的全部图），每条右边可复制原话、在访达里选中这一条的文件，
 *        编辑批注时粘贴图片挂到这条，光标处插入「[图片 #k]」；粘贴的图是一排方形缩略图（Attachments：#k、悬停出 ×、可撤销、点开看大图）。底部一行写快捷键，齿轮打开设置窗口。列表页与文件夹页右上角都有关闭（×，同 Esc）。从审阅下拉点进来时滚到那一条并用淡朱红标出。
 *        拾取中面板不接指针、失焦不收，供批注 Mark 自己。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { imageURL } from "./imagePath";
import { effect, Image, keymap, Scroll, signal, Text, View, type InputRef } from "nsh";
import { imageNo, keepAtomic, pastedOf, picturesOf, sceneOf, tokenOf } from "./attach";
import { Attachments, hasUndo, openViewer, viewing } from "./Attachments";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { Badge, Button, C, Dot, enter, F, Label, material, Notice, paper, R, S, Separator, SP, T, ToolButton, Z } from "./design";
import { dock, openOf, screens } from "./dock";
import { beside, screenAt, center } from "./geometry";
import { reshootAndShow } from "./after";
import type { After, Item, Point, Project } from "./os";
import { picking, start } from "./pick";
import {
  attachPaste,
  choose,
  copyPrompt,
  copySay,
  createProject,
  current,
  editSay,
  findProject,
  itemsOf,
  pasteImageItem,
  projects,
  removeItem,
  renameProject,
  reveal,
  revealItem,
} from "./projects";
import { describe } from "./prompt";
import { cancelRoot, changeRoot, choosingFolder, rootAsk, rootPath, switchRoot, tilde, useAnyway, type RootAsk } from "./root";
import { Origin, part } from "./self";
import { os } from "./system";
import { keyLabel, openSettings } from "./prefs";
import { hasUpdate } from "./update";
import { closeLibrary, library, notify, openLibrary, PREFS, UNDO } from "./ui";

export const PANEL = { w: 360, h: 480 };
// 正在改的东西：项目名，或某条批注的文字；Esc 先退出这里
const editing = signal<{ kind: "name" } | { kind: "say"; n: number } | null>(null);
const draftText = signal("");
const armed = signal<number | null>(null); // 再按一次即删除的那条

export function escapeLibrary(): boolean {
  if (editing()) {
    editing.set(null);
    return true;
  }
  if (!library()) return false;
  closeLibrary();
  return true;
}

// 文件夹页里什么都没选时粘贴：一张图自成一条批注。输入框里的粘贴由输入框自己处理
export function pasteIntoFolder() {
  const path = library()?.path;
  if (!path || editing() || picking()) return;
  void pasteImageItem(path).then((item) => notify(item ? `第 ${item.n} 条：粘贴的图片` : "剪贴板里没有图片"));
}

const when = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime())
    ? ""
    : `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ` +
        `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function Permissions() {
  const ref = part("Permissions", "权限提示");
  const allowed = os().permissions();
  const missing = [
    !allowed.accessibility && { kind: "accessibility" as const, label: "辅助功能未开：选不到元素" },
    !allowed.screen && { kind: "screen" as const, label: "屏幕录制未开：不能截图和识字" },
  ].filter(Boolean) as { kind: "accessibility" | "screen"; label: string }[];
  return (
    <View ref={ref} style={{ gap: 6 }}>
      {missing.map((m) => (
        <Notice id={"permit-" + m.kind} label={m.label} action="去设置" onPress={() => os().openPermissionSettings(m.kind)} />
      ))}
    </View>
  );
}

// 一行一个项目：点行进去。悬停的行与当前组的行在右边露出「复制提示词」「在访达中显示」，代替箭头
function ProjectRow(p: { project: Project }) {
  const ref = part("ProjectRow", "项目行");
  const here = () => p.project.path === current();
  const hover = signal(false);
  const name = p.project.name;
  return (
    <View
      ref={ref}
      testID={"project-" + name}
      role="button"
      accessibilityLabel={name}
      onPress={() => openLibrary(p.project.path)}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{ flexDirection: "row", alignItems: "center", gap: 10, height: 48, paddingHorizontal: 10, borderRadius: R.button, cursor: "pointer" }}
      hoverStyle={{ backgroundColor: C.hover }}
    >
      <ToolButton id={"open-" + p.project.name} name={here() ? "folderOpen" : "folder"} label="" action={() => openLibrary(p.project.path)} color={here() ? C.mark : C.meta} />
      <View style={{ flex: 1, gap: 2 }}>
        <Label weight={T.medium} color={C.strong}>
          {p.project.name}
        </Label>
        <Label size={T.caption} color={C.meta}>
          {`${p.project.items} 条 · ${when(p.project.updatedAt)}${here() ? " · 当前" : ""}`}
        </Label>
      </View>
      {hover() || here() ? (
        <View style={{ flexDirection: "row", gap: 2 }}>
          <ToolButton id={"copyPrompt-" + name} name="copy" label="复制提示词" tip action={() => void copyPrompt(p.project.path)} size={26} color={C.meta} />
          <ToolButton id={"reveal-" + name} name="folderOpen" label="在访达中显示" tip action={() => reveal(p.project.path)} size={26} color={C.meta} />
        </View>
      ) : (
        <ToolButton id={"enter-" + name} name="next" label="" action={() => openLibrary(p.project.path)} size={22} color={C.faint} />
      )}
    </View>
  );
}

function ProjectsPage() {
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Label size={T.base} weight={T.semibold} color={C.strong}>
            项目
          </Label>
          <RootLine />
        </View>
        <ToolButton
          id="newProject"
          name="plus"
          label="新建项目"
          action={() => {
            const made = createProject();
            if (made) {
              openLibrary(made.path);
              draftText.set(made.name);
              editing.set({ kind: "name" });
            }
          }}
        />
        <CloseButton />
      </View>
      {rootAsk() ? <RootAskBox /> : null}
      <Permissions />
      <Separator />
      <Scroll style={{ flex: 1 }}>
        {projects().map((project) => (
          <ProjectRow project={project} />
        ))}
        {!projects().length ? (
          <View style={{ paddingVertical: 48, alignItems: "center", gap: 6 }}>
            <Label color={C.sub}>还没有项目</Label>
            <Label size={T.caption} color={C.meta}>
              直接点把手开始批注，会自动建一个
            </Label>
          </View>
        ) : null}
      </Scroll>
      <Settings />
    </>
  );
}

// 右上角的关闭：点面板外面或按 Esc 也能关，但不是人人知道
function CloseButton() {
  return <ToolButton id="closeLibrary" name="close" label="关闭 Esc" tip action={() => (editing.set(null), closeLibrary())} color={C.meta} />;
}

// 批注文件夹在哪：路径（主目录缩成 ~）点了就能换；旁边是在访达中显示与更改…
function RootLine() {
  const ref = part("RootLine", "批注文件夹位置");
  return (
    <View ref={ref} style={{ flexDirection: "row", alignItems: "center", gap: SP.s2 }}>
      <View
        testID="root"
        role="button"
        accessibilityLabel="更改批注文件夹"
        tooltip="更改批注文件夹…"
        onPress={() => void changeRoot()}
        style={{ flexShrink: 1, cursor: "pointer" }}
      >
        <Label size={T.caption} color={C.meta}>
          {tilde(rootPath())}
        </Label>
      </View>
      <ToolButton id="revealRoot" name="folderOpen" label="在访达中显示" tip action={() => reveal(rootPath())} size={Z.iconSm + SP.s8} color={C.meta} />
      <ToolButton id="changeRoot" name="rename" label="更改…" tip action={() => void changeRoot()} size={Z.iconSm + SP.s8} color={C.meta} />
    </View>
  );
}

// 换批注文件夹途中问的一句：选的在云盘里先提醒（仍然使用 / 重新选）；原来有组时问一次搬不搬
export function RootAskBox() {
  const ref = part("RootAsk", "换批注文件夹时的提醒与询问");
  const ask = () => rootAsk();
  const cloud = () => (ask()?.kind === "cloud" ? (ask() as Extract<RootAsk, { kind: "cloud" }>) : null);
  const move = () => (ask()?.kind === "move" ? (ask() as Extract<RootAsk, { kind: "move" }>) : null);
  return (
    <View
      ref={ref}
      testID="rootAsk"
      style={{ ...enter(-3, 0.99), gap: SP.s8, padding: SP.s8 + SP.s2, borderRadius: R.button, backgroundColor: cloud() ? C.warnBg : C.band }}
    >
      {cloud() ? (
        <Label size={T.caption} color={C.warn} lines={3}>
          {`「${tilde(cloud()!.path)}」在${cloud()!.place}里：截图会在后台一直同步、占地方，两台电脑同时改还会冲突。`}
        </Label>
      ) : (
        <Label size={T.caption} color={C.ink} lines={3}>
          {`原来的 ${move()?.count ?? 0} 组也搬到「${tilde(move()?.to ?? "")}」吗？`}
        </Label>
      )}
      {cloud() ? (
        <View style={{ flexDirection: "row", gap: SP.s4 }}>
          <Button id="rootAnyway" label="仍然使用" action={useAnyway} />
          <Button id="rootRechoose" label="重新选" primary action={() => void changeRoot()} />
          <Button id="rootCancel" label="取消" action={cancelRoot} />
        </View>
      ) : (
        <View style={{ flexDirection: "row", gap: SP.s4 }}>
          <Button id="rootMove" label="搬过去" primary action={() => void switchRoot(move()!.to, true)} />
          <Button id="rootSwitch" label="只换位置" action={() => void switchRoot(move()!.to, false)} />
          <Button id="rootCancel" label="取消" action={cancelRoot} />
        </View>
      )}
    </View>
  );
}

// 底部一行：快捷键（跟着设置走）与齿轮，点齿轮打开设置窗口（面板宽 360，写短才不被截断）
function Settings() {
  const ref = part("Settings", "设置与快捷键");
  return (
    <View ref={ref} testID="settings" style={{ gap: SP.s4, paddingTop: SP.s4 }}>
      <Separator />
      <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s4 }}>
        <Label size={T.caption} color={C.meta} flex>
          {`开始标注 ${keyLabel("start") || "未设置"}${keyLabel("handOff") ? ` · 交出去 ${keyLabel("handOff")}` : ""} · 撤销 ${keymap.label(UNDO)}`}
        </Label>
        <ToolButton id="openSettings" name="gear" label={`设置 ${keymap.label(PREFS)}`} tip action={openSettings} size={Z.iconSm + SP.s8} color={C.meta}>
          {hasUpdate() ? <Dot id="openSettings-dot" corner /> : null}
        </ToolButton>
      </View>
    </View>
  );
}

// 改前改后并排：同一块，同样的像素密度；没拍成时写原因
const PAIR_H = 96;
function BeforeAfter(p: { path: string; item: Item; after: After }) {
  const ref = part("BeforeAfter", "改前改后");
  const n = p.item.n;
  if (!p.after.shot)
    return (
      <View ref={ref} testID={"after-missing-" + n}>
        <Label size={T.caption} color={C.danger}>
          {"改后图没拍成：" + (p.after.missing ?? "原因不明")}
        </Label>
      </View>
    );
  const pic = (id: string, label: string, shot: string) => (
    <View testID={id} style={{ flex: 1, gap: 2 }}>
      <Label size={T.caption} color={C.meta}>
        {label}
      </Label>
      <Image
        src={imageURL(p.path + "/" + shot)}
        style={{ height: PAIR_H, objectFit: "contain", borderRadius: R.xs, borderWidth: 1, borderColor: C.line, backgroundColor: C.band }}
      />
    </View>
  );
  return (
    <View ref={ref} style={{ flexDirection: "row", gap: 6, paddingTop: 2 }}>
      {p.after.before ? pic("before-" + n, "改前", p.after.before) : null}
      {pic("after-" + n, "改后", p.after.shot)}
    </View>
  );
}

// 这条指的是哪儿：细节图，没有就全貌图或概览图（框和编号画在上面）。点开看这条的全部图。
// 拍过改后图的条目由改前改后并排代替；只有粘贴图的条目由那排缩略图代替
const SCENE_H = 72;
function Scene(p: { path: string; item: Item }) {
  const ref = part("ItemRow.scene", "批注的图");
  const shot = sceneOf(p.item)[0];
  if (!shot) return null;
  return (
    <View
      ref={ref}
      testID={"scene-" + p.item.n}
      role="button"
      accessibilityLabel="看大图"
      onPress={() => {
        const shots = picturesOf(p.item);
        openViewer({ path: p.path, shots, index: Math.max(0, shots.indexOf(shot)), host: "window", from: "library" });
      }}
      style={{ cursor: "zoom-in", paddingTop: 2 }}
    >
      <Image
        src={"file://" + p.path + "/" + shot}
        style={{ height: SCENE_H, objectFit: "contain", borderRadius: R.xs, borderWidth: 1, borderColor: C.line, backgroundColor: C.band }}
      />
    </View>
  );
}

// 正在改的那条的输入框：同一时刻只有一条在改。粘贴图片在后台，回来时行可能已重建，按这里找当下的输入框
let sayInput: InputRef | undefined;
function ItemRow(p: { path: string; item: Item; reveal?: (y: number) => void }) {
  const ref = part("ItemRow", "批注行");
  const n = p.item.n;
  const focused = () => library()?.focus === n;
  const editingThis = () => {
    const e = editing();
    return e?.kind === "say" && e.n === n;
  };
  const commit = () => {
    editSay(p.path, n, draftText());
    editing.set(null);
  };
  return (
    <View
      ref={ref}
      testID={"item-" + n}
      onLayout={(e) => focused() && p.reveal?.(e.bounds.origin.y)}
      style={{ flexDirection: "row", gap: 10, paddingVertical: 10, paddingHorizontal: 6, borderRadius: R.button, backgroundColor: focused() ? C.onFill : C.transparent }}
    >
      <Badge n={n} size={20} />
      <View style={{ flex: 1, gap: 4 }}>
        {editingThis() ? (
          <Input
            ref={(r) => (sayInput = r)}
            testID={"say-" + n}
            autoFocus
            value={draftText()}
            onChange={(e) => {
              // 「[图片 #k]」是一整块（同就地输入框）
              const kept = keepAtomic(draftText(), e.value);
              draftText.set(kept.value);
              if (kept.caret !== undefined) queueMicrotask(() => sayInput?.setSelection(kept.caret!));
            }}
            onSubmit={commit}
            onBlur={() => !viewing() && commit()}
            onPaste={(e) => {
              // 粘贴图片：存进 shots/ 并挂到这条，光标处插入「[图片 #k]」；文字照常插入
              if (e.files.some((f) => f.type.startsWith("image/")))
                void attachPaste(p.path, n).then((shot) => {
                  if (!shot) return;
                  sayInput?.insertText(tokenOf(imageNo(shot)));
                  notify("已附上图片");
                });
            }}
            style={{ fontFamily: F.ui, fontSize: T.sm, color: C.ink, height: 26, caretColor: C.mark, borderBottomWidth: 1, borderColor: C.mark }}
          />
        ) : (
          <View
            testID={"text-" + n}
            onPress={() => {
              draftText.set(p.item.say);
              editing.set({ kind: "say", n });
            }}
            style={{ cursor: "text" }}
          >
            <Text style={{ fontFamily: F.ui, fontSize: T.sm, color: p.item.say ? C.ink : C.faint, numberOfLines: 3, lineHeight: 19 }}>
              {p.item.say || "（没写批注，点这里补一句）"}
            </Text>
          </View>
        )}
        <Label size={T.caption} color={C.meta}>
          {describe(p.item)}
        </Label>
        {pastedOf(p.item.shots).length || hasUndo(p.path, n) ? (
          <Attachments
            path={p.path}
            n={n}
            shots={p.item.shots}
            host="window"
            from="library"
            text={editingThis() ? { get: draftText, set: (v) => draftText.set(v) } : undefined}
          />
        ) : null}
        {p.item.after?.shot ? null : <Scene path={p.path} item={p.item} />}
        {p.item.after ? <BeforeAfter path={p.path} item={p.item} after={p.item.after} /> : null}
      </View>
      {armed() === n ? (
        <View testID={"delete-" + n} onPress={() => (removeItem(p.path, n), armed.set(null))} style={{ cursor: "pointer", justifyContent: "center", paddingHorizontal: 6 }}>
          <Label size={T.caption} color={C.danger} weight={T.semibold}>
            删除？
          </Label>
        </View>
      ) : (
        <>
          <ToolButton id={"copy-" + n} name="copy" label="复制这条" tip action={() => void copySay(p.item)} size={24} color={C.meta} />
          <ToolButton id={"locate-" + n} name="folderOpen" label="在访达中显示" tip action={() => revealItem(p.path, n)} size={24} color={C.meta} />
          <ToolButton id={"delete-" + n} name="trash" label="删除这条" tip action={() => armed.set(n)} size={24} color={C.meta} />
        </>
      )}
    </View>
  );
}

function FolderPage(p: { project: Project }) {
  const actions = part("FolderPage.actions", "打开文件夹与复制提示词");
  const more = part("FolderPage.addMore", "继续添加");
  const path = () => p.project.path;
  // 从审阅下拉点进来的那一条：排好版后滚到它。不给 Scroll 挂 ref（挂了之后改字中粘贴会丢焦点），改用 contentOffset
  const focusY = signal(0);
  const scrollToFocus = (y: number) => focusY.set(Math.max(0, y - SP.s8));
  const rename = () => {
    const renamed = renameProject(path(), draftText());
    editing.set(null);
    if (renamed) openLibrary(renamed.path);
  };
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <ToolButton id="back" name="back" label="所有项目" action={() => (editing.set(null), openLibrary())} />
        {editing()?.kind === "name" ? (
          <Input
            testID="name"
            autoFocus
            selectTextOnFocus
            value={draftText()}
            onChange={(e) => draftText.set(e.value)}
            onSubmit={rename}
            style={{ flex: 1, fontFamily: F.ui, fontSize: T.base, fontWeight: T.semibold, color: C.strong, height: 28, caretColor: C.mark }}
          />
        ) : (
          <View style={{ flex: 1 }}>
            <Label id="projectName" size={T.base} weight={T.semibold} color={C.strong}>
              {p.project.name}
            </Label>
          </View>
        )}
        <ToolButton
          id="rename"
          name={editing()?.kind === "name" ? "check" : "rename"}
          label={editing()?.kind === "name" ? "保存名称" : "改名"}
          action={() => {
            if (editing()?.kind === "name") rename();
            else {
              draftText.set(p.project.name);
              editing.set({ kind: "name" });
            }
          }}
        />
        <CloseButton />
      </View>
      <Label size={T.caption} color={C.meta}>
        {tilde(path())}
      </Label>
      <Permissions />
      <View ref={actions} style={{ flexDirection: "row", gap: 8 }}>
        <Button id="reveal" label="打开文件夹" icon="folderOpen" action={() => reveal(path())} />
        <Button id="copyPrompt" label="复制提示词" icon="copy" primary action={() => void copyPrompt(path())} />
        <Button id="reshoot" label="拍改后图" icon="image" action={() => void reshootAndShow(path())} />
      </View>
      <Separator />
      <Scroll contentOffset={{ y: focusY() }} style={{ flex: 1 }}>
        {itemsOf(path()).map((item) => (
          <ItemRow path={path()} item={item} reveal={scrollToFocus} />
        ))}
        {!p.project.items ? (
          <View style={{ paddingVertical: 40, alignItems: "center" }}>
            <Label size={T.caption} color={C.meta}>
              还没有批注
            </Label>
          </View>
        ) : null}
      </Scroll>
      <View
        ref={more}
        testID="addMore"
        role="button"
        accessibilityLabel="继续添加"
        onPress={() => {
          choose(path());
          void start();
        }}
        style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, height: 32, borderRadius: R.button, cursor: "pointer" }}
        hoverStyle={{ backgroundColor: C.hover }}
      >
        <Text style={{ fontFamily: F.ui, fontSize: T.sm, color: C.mark }}>＋</Text>
        <Label color={C.ink}>继续添加批注</Label>
      </View>
    </>
  );
}

export function LibraryPanel() {
  const ref = part("LibraryPanel", "项目面板");
  const page = () => {
    const path = library()?.path;
    return path ? findProject(path) : null;
  };
  const motion = enter(4);
  return (
    <View
      ref={ref}
      testID="library"
      macos={material.macos}
      windows={material.windows}
      style={{ ...paper(R.card, S.dialog), ...motion, width: PANEL.w, height: PANEL.h, padding: 14, gap: 10 }}
    >
      {page() ? <FolderPage project={page()!} /> : <ProjectsPage />}
    </View>
  );
}

// 面板贴着把手：先右后左、再下后上；窗口四周多留 SHADE 给阴影
const SHADE = 24;
export function libraryAt(): Point {
  const anchor = openOf(dock()); // 贴着展开后的把手摆，免得压住展开的按钮
  return beside(anchor, PANEL, screenAt(screens(), center(anchor)).visible);
}

export function LibraryWindow() {
  effect(() => {
    if (!library()) return;
    const at = libraryAt();
    Window.get("library")?.setBounds({ origin: { x: at.x - SHADE, y: at.y - SHADE } });
  });
  const at = libraryAt();
  return (
    <Window
      id="library"
      kind="popup"
      title="Mark 项目"
      frame="none"
      transparent
      shadow={false}
      level="aboveDock"
      workspaces="all"
      pointerEvents={picking() ? "none" : "box-none"}
      open={!!library()}
      onOpenChange={(e) => {
        if (!e.open) closeLibrary();
      }}
      closeOnBlur={false}
      onFocusChange={(e) => {
        // 失焦即收起；拾取中拾取层拿走焦点时不收，面板留着供批注；选文件夹的窗口、看大图开着时也不收，回来接着用
        if (!e.focused && !picking() && !choosingFolder() && !viewing()) closeLibrary();
      }}
      closeOnEscape={false}
      defaultPosition={{ x: at.x - SHADE, y: at.y - SHADE }}
      defaultSize={{ width: PANEL.w + 2 * SHADE, height: PANEL.h + 2 * SHADE }}
    >
      <Origin.Provider value={() => ({ x: libraryAt().x - SHADE, y: libraryAt().y - SHADE })}>
        <View style={{ flex: 1, padding: SHADE, pointerEvents: "box-none" }}>
          <LibraryPanel />
        </View>
      </Origin.Provider>
    </Window>
  );
}
