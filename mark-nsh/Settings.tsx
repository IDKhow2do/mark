/**
 * [INPUT]: 依赖 prefs 的设置、录快捷键、冲突与开机启动，update 的更新状态与动作，root 的换批注文件夹（changeRoot / rootAsk / rootPath / tilde），Library 的 RootAskBox，
 *           projects 的 reveal，system 的权限查询与打开系统设置，self 的部件登记，design 的组件与变量，NSH 的 appInfo、openUrl、keymap、platform 与 nsh/desktop 的 Window。
 * [OUTPUT]: 提供 SettingsWindow（设置窗口）与 SettingsPage（窗口里的内容，预览铺图用）。
 * [POS]: Mark 的设置：存储位置、快捷键（标注、截图、交出与项目三组全局的，截图里的工具键一组；每行可录、可清除、可恢复默认；按住说话 ⌃ / fn 二选一）、权限（四项的状态与去开启）、通用（开机启动、听写语言）、关于（版本、更新、配了每夜版时的渠道、源码链接、许可）。
 *        有新版本时「关于」小标题旁一个小点，更新一行写现状（有新版本、下载进度、等标完再装、失败的原因），按钮跟着换（检查更新、更新、再试一次）。
 *        一扇普通窗口（会激活 Mark，菜单栏出现 Mark 的菜单），纸面与面板同一套设计变量。⌘,、托盘、面板底部与审阅下拉的齿轮打开它（入口在 Mark.tsx 与各面板）。
 *        权限在窗口拿到焦点时重查（从系统设置回来就是新的）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { appInfo, effect, keymap, openUrl, platform, Scroll, signal, untracked, View, type JSX, type ViewRef } from "nsh";
import { Window } from "nsh/desktop";
import { Button, C, Dot, Icon, Keycap, Label, R, Segment, Separator, SP, Switch, T, ToolButton, Z } from "./design";
import { RootAskBox } from "./Library";
import type { PermissionKind } from "./os";
import { reveal } from "./projects";
import { changeRoot, rootAsk, rootPath, tilde } from "./root";
import { part } from "./self";
import {
  cancelRecording,
  clearKey,
  closeSettings,
  DEFAULT_KEYS,
  isGlobal,
  keyLabel,
  keyOf,
  LANG_LABEL,
  loginItem,
  prefs,
  recordError,
  recording,
  recordInto,
  resetKey,
  savePrefs,
  settings,
  SHORTCUTS,
  taken,
  strokeOf,
  takeStroke,
  TALK_WHY,
  talkLabel,
  type KeyGroup,
  type Lang,
  type ShortcutName,
} from "./prefs";
import { os } from "./system";
import { PREFS, UNDO } from "./ui";
import { applyUpdate, channelsOn, checkUpdate, hasUpdate, updateLine, updateState, type UpdateState } from "./update";

export const SETTINGS = { w: 480, h: 640, bar: 38 };
export const REPO = "https://github.com/IDKhow2do/mark";
const mac = platform.os === "macos";

// ---- 版式：一节一个小标题，下面一张卡片，卡片里一行一项 ----
function Section(p: { id: string; title: string; dot?: boolean; children: JSX.Element }) {
  return (
    <View testID={p.id} style={{ gap: SP.s8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s4 }}>
        <Label size={T.caption} color={C.meta} weight={T.medium}>
          {p.title}
        </Label>
        {p.dot ? <Dot id={p.id + "-dot"} /> : null}
      </View>
      <View style={{ borderRadius: R.card, borderWidth: 1, borderColor: C.line, backgroundColor: C.raised, paddingHorizontal: SP.s12 }}>{p.children}</View>
    </View>
  );
}
function Row(p: { label: string; hint?: string; hintId?: string; hintColor?: string; below?: JSX.Element; children?: JSX.Element; last?: boolean }) {
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s12, minHeight: 48, paddingVertical: SP.s8 }}>
        <View style={{ flex: 1, gap: SP.s2 }}>
          <Label color={C.strong}>{p.label}</Label>
          {p.hint ? (
            <Label id={p.hintId} size={T.caption} color={p.hintColor ?? C.meta} lines={2}>
              {p.hint}
            </Label>
          ) : null}
          {p.below}
        </View>
        {p.children}
      </View>
      {p.last ? null : <Separator />}
    </>
  );
}
// 小字按钮：恢复默认、链接
function TextAction(p: { id: string; label: string; action: () => void; color?: string }) {
  return (
    <View testID={p.id} role="button" accessibilityLabel={p.label} onPress={p.action} style={{ cursor: "pointer", paddingVertical: SP.s2 }}>
      <Label size={T.caption} color={p.color ?? C.mark}>
        {p.label}
      </Label>
    </View>
  );
}

// ---- 存储位置 ----
function Storage() {
  const ref = part("Settings.storage", "设置 · 存储位置");
  return (
    <View ref={ref}>
      <Section id="settings-storage" title="存储位置">
        <View style={{ paddingTop: SP.s12, paddingBottom: SP.s8, gap: SP.s2 }}>
          <Label color={C.strong}>批注文件夹</Label>
          <Label size={T.caption} color={C.meta}>
            每组批注一个文件夹，图与说明都在里面
          </Label>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s8, paddingBottom: SP.s12 }}>
          <View style={{ flex: 1, height: Z.control, justifyContent: "center", paddingHorizontal: SP.s8, borderRadius: R.input, backgroundColor: C.band }}>
            <Label id="settings-root" size={T.caption} color={C.ink}>
              {tilde(rootPath())}
            </Label>
          </View>
          <Button id="settings-reveal" label="在访达中显示" action={() => reveal(rootPath())} />
          <Button id="settings-changeRoot" label="更改…" primary action={() => void changeRoot()} />
        </View>
        {rootAsk() ? (
          <View style={{ paddingBottom: SP.s12 }}>
            <RootAskBox />
          </View>
        ) : null}
      </Section>
    </View>
  );
}

// ---- 快捷键：分四组，一行一个：名字、恢复默认、清除、键帽（点了录）。按住说话 ⌃ / fn 二选一，跟在标注里 ----
// 全局的在任何应用里都能按；截图里的只在截图时按，单按一个字母也行
function Recorder(p: { name: ShortcutName; label: string; last?: boolean }) {
  let node: ViewRef | undefined;
  const now = () => keyOf(p.name);
  const on = () => recording() === p.name;
  const error = () => (recordError()?.name === p.name ? recordError()!.text : "");
  const busy = () => (on() ? "" : (taken()[p.name] ?? ""));
  return (
    <>
      <View style={{ gap: SP.s2, paddingVertical: SP.s4 + 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s8, minHeight: Z.control }}>
          <View style={{ flex: 1 }}>
            <Label color={C.strong}>{p.label}</Label>
          </View>
          {now() !== DEFAULT_KEYS[p.name] && !on() ? <TextAction id={`reset-${p.name}`} label="恢复默认" action={() => resetKey(p.name)} /> : null}
          {now() && !on() ? (
            <ToolButton id={`clear-${p.name}`} name="close" label={`清除${p.label}的快捷键`} tip size={Z.controlSm} color={C.meta} action={() => clearKey(p.name)} />
          ) : null}
          <Keycap
            id={`key-${p.name}`}
            label={`${p.label}的快捷键`}
            keys={now() ? keyLabel(p.name) : "未设置"}
            recording={on()}
            error={!!error()}
            nodeRef={(n) => (node = n)}
            action={() => {
              if (on()) return cancelRecording();
              recordInto(p.name);
              node?.focus();
            }}
            onKeyDown={(e) => {
              if (!on()) return;
              const stroke = strokeOf(e);
              if (stroke) takeStroke(stroke);
            }}
          />
        </View>
        {error() || busy() ? (
          <Label id={`key-${p.name}-error`} size={T.caption} color={C.danger} lines={2}>
            {error() || busy()}
          </Label>
        ) : null}
      </View>
      {p.last ? null : <Separator />}
    </>
  );
}
const GROUPS: { group: KeyGroup; title: string; note?: string }[] = [
  { group: "mark", title: "标注" },
  { group: "shot", title: "截图" },
  { group: "project", title: "交出与项目" },
  { group: "snip", title: "截图里", note: "只在截图时按，单按一个字母也行" },
];
function KeyGroupCard(p: { group: KeyGroup; title: string; note?: string }) {
  const rows = SHORTCUTS.filter((k) => k.group === p.group);
  const talk = p.group === "mark";
  return (
    <View testID={`settings-keys-${p.group}`} style={{ gap: SP.s4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s8, paddingHorizontal: SP.s4 }}>
        <Label size={T.caption} color={C.sub}>
          {p.title}
        </Label>
        {p.note ? (
          <Label size={T.caption} color={C.meta}>
            {p.note}
          </Label>
        ) : null}
      </View>
      <View style={{ borderRadius: R.card, borderWidth: 1, borderColor: C.line, backgroundColor: C.raised, paddingHorizontal: SP.s12 }}>
        {rows.map((k, i) => (
          <Recorder name={k.name} label={k.label} last={!talk && i === rows.length - 1} />
        ))}
        {talk ? (
          <Row label="按住说话" hint={`拾取中单独按住 · ${TALK_WHY}`} last>
            {mac ? (
              <Segment
                id="talkKey"
                value={prefs().talk}
                options={[
                  { value: "control", label: talkLabel("control") },
                  { value: "fn", label: talkLabel("fn") },
                ]}
                onChange={(talk) => savePrefs({ talk })}
              />
            ) : (
              <Label color={C.strong}>{talkLabel("control")}</Label>
            )}
          </Row>
        ) : null}
      </View>
    </View>
  );
}
function Shortcuts() {
  const ref = part("Settings.shortcuts", "设置 · 快捷键");
  return (
    <View ref={ref} testID="settings-shortcuts" style={{ gap: SP.s8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s8 }}>
        <Label size={T.caption} color={C.meta} weight={T.medium}>
          快捷键
        </Label>
        <Label size={T.caption} color={C.meta}>
          前三组在任何应用里都能按
        </Label>
      </View>
      {GROUPS.map((g) => (
        <KeyGroupCard group={g.group} title={g.title} note={g.note} />
      ))}
      <View style={{ paddingHorizontal: SP.s4 }}>
        <Label size={T.caption} color={C.meta}>
          {`撤销 ${keymap.label(UNDO)}、设置 ${keymap.label(PREFS)} 固定不变`}
        </Label>
      </View>
    </View>
  );
}

// ---- 权限：四项的现状，缺的给「去开启」。窗口拿到焦点时重查 ----
const seen = signal(0);
const PERMITS: { kind: PermissionKind; label: string; hint: string }[] = [
  { kind: "accessibility", label: "辅助功能", hint: "选元素、读界面上的字" },
  { kind: "screen", label: "屏幕录制", hint: "截图与识字（只在本机）" },
  { kind: "microphone", label: "麦克风", hint: "按住说话时听你说" },
  { kind: "speech", label: "语音识别", hint: "说的话只在这台电脑上识别" },
];
function Permits() {
  const ref = part("Settings.permissions", "设置 · 权限");
  const allowed = () => (seen(), os().permissions());
  return (
    <View ref={ref}>
      <Section id="settings-permissions" title="权限">
        {mac ? (
          PERMITS.map((p, i) => (
            <Row label={p.label} hint={p.hint} last={i === PERMITS.length - 1}>
              {allowed()[p.kind] ? (
                <View testID={`permit-${p.kind}-on`} style={{ flexDirection: "row", alignItems: "center", gap: SP.s4 }}>
                  <Icon name="check" size={Z.iconSm} color={C.success} />
                  <Label size={T.caption} color={C.success}>
                    已开
                  </Label>
                </View>
              ) : (
                <Button id={`permit-${p.kind}-open`} label="去开启" primary action={() => os().openPermissionSettings(p.kind)} />
              )}
            </Row>
          ))
        ) : (
          <Row label="Windows 不需要另开授权" last />
        )}
      </Section>
    </View>
  );
}

function refreshSettings() {
  seen.set(seen() + 1);
  refreshLogin();
}

// ---- 通用：开机启动（系统说了算，打开时现问）、听写语言 ----
const login = signal<boolean | null>(null);
const loginError = signal("");
function refreshLogin() {
  void loginItem.get().then(
    (on) => login.set(on),
    () => login.set(false),
  );
}
function setLogin(on: boolean) {
  loginError.set("");
  login.set(on);
  loginItem.set(on).then(
    () => refreshLogin(),
    (e: unknown) => {
      login.set(!on);
      const code = (e as { code?: string })?.code;
      loginError.set(code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" ? "开发版不能开机启动，装好的 Mark 才行" : "没能改：" + (e instanceof Error ? e.message : "系统拒绝了"));
    },
  );
}
function General() {
  const ref = part("Settings.general", "设置 · 通用");
  return (
    <View ref={ref}>
      <Section id="settings-general" title="通用">
        <Row label="开机时启动 Mark" hint={loginError() || "登录后把手就在老地方"}>
          <Switch id="loginItem" label="开机时启动 Mark" on={!!login()} disabled={login() === null} action={() => setLogin(!login())} />
        </Row>
        <Row label="听写语言" hint="先按这个识别，本机不支持再换另一个" last>
          <Segment
            id="lang"
            value={prefs().lang}
            options={(Object.keys(LANG_LABEL) as Lang[]).map((value) => ({ value, label: LANG_LABEL[value] }))}
            onChange={(lang) => savePrefs({ lang })}
          />
        </Row>
      </Section>
    </View>
  );
}

// ---- 更新：一行写现状与该做的事，下面一行选渠道 ----
// 组件只画一次：这一行写成随 updateState 重画的表达式（About 里 {updateRow(updateState())}）
const notesOpen = signal(false);
function updateRow(s: UpdateState) {
  const found = "found" in s ? s.found : undefined;
  const failed = s.kind === "failed";
  const action =
    s.kind === "available"
      ? { id: "settings-update", label: found!.canInstall ? "更新" : "去下载", run: applyUpdate, primary: true }
      : failed && s.retry
        ? { id: "settings-update-retry", label: "再试一次", run: () => void (s.found ? applyUpdate() : checkUpdate(true)), primary: false }
        : s.kind === "idle" || s.kind === "latest"
          ? { id: "settings-check-update", label: "检查更新", run: () => void checkUpdate(true), primary: false }
          : null;
  // 下载进度：一条细线，宽度跟着下载走
  const bar =
    s.kind === "downloading" ? (
      <View testID="settings-update-progress" style={{ height: 3, borderRadius: R.pill, backgroundColor: C.band, marginTop: SP.s4, overflow: "hidden" }}>
        <View style={{ height: 3, width: `${Math.round((s.progress ?? 0.05) * 100)}%`, backgroundColor: C.mark }} />
      </View>
    ) : null;
  // 有新版本时可以展开更新内容
  const notes =
    s.kind === "available" && found?.notes ? (
      <View style={{ gap: SP.s4 }}>
        <TextAction id="settings-update-notes" label={notesOpen() ? "收起更新内容" : "更新内容…"} action={() => notesOpen.set(!notesOpen())} />
        {notesOpen() ? (
          <Label id="settings-update-notes-text" size={T.caption} color={C.sub} lines={8}>
            {found.notes}
          </Label>
        ) : null}
      </View>
    ) : null;
  return (
    <Row
      label="更新"
      hint={updateLine(s)}
      hintId="settings-update-line"
      hintColor={failed ? C.warn : s.kind === "available" ? C.strong : undefined}
      below={
        <>
          {bar}
          {notes}
        </>
      }
    >
      {action ? <Button id={action.id} label={action.label} primary={action.primary} action={action.run} /> : null}
    </Row>
  );
}

// ---- 关于：版本、更新、源码、许可 ----
function About() {
  const ref = part("Settings.about", "设置 · 关于");
  const info = appInfo();
  const version = `${info.version ?? "0.0.0"}（${info.build ?? 0}）${info.development ? " · 开发版" : ""}`;
  return (
    <View ref={ref}>
      <Section id="settings-about" title="关于" dot={hasUpdate()}>
        <Row label="Mark" hint="在屏幕上圈出要改的地方，交给 Agent">
          <Label id="settings-version" size={T.caption} color={C.sub}>
            {version}
          </Label>
        </Row>
        {updateRow(updateState())}
        {channelsOn() ? (
          <Row label="更新渠道" hint="每夜版跟着最新的改动，可能不稳">
            <Segment
              id="updateChannel"
              value={prefs().channel}
              options={[
                { value: "stable", label: "正式版" },
                { value: "nightly", label: "每夜版" },
              ]}
              onChange={(channel) => {
                savePrefs({ channel });
                void checkUpdate(true); // 换了渠道就按新渠道查一次
              }}
            />
          </Row>
        ) : null}
        <Row label="源码" hint={REPO.replace("https://", "")}>
          <Button id="settings-repo" label="在 GitHub 上看" action={() => void openUrl(REPO).catch(() => false)} />
        </Row>
        <Row label="许可" hint="代码的许可见仓库；图标来自 Lucide（ISC 许可）" last />
      </Section>
    </View>
  );
}

export function SettingsPage() {
  const ref = part("SettingsPage", "设置");
  return (
    <View ref={ref} testID="settings-page" style={{ flex: 1, backgroundColor: C.paper }}>
      <View style={{ height: SETTINGS.bar, alignItems: "center", justifyContent: "center" }}>
        <Label weight={T.semibold} color={C.strong}>
          设置
        </Label>
      </View>
      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: SP.s20, paddingTop: SP.s4, paddingBottom: SP.s20, gap: SP.s20 }}>
          <Storage />
          <Shortcuts />
          <Permits />
          <General />
          <About />
        </View>
      </Scroll>
    </View>
  );
}

export function SettingsWindow() {
  // 每次打开都现问权限与开机启动（从系统设置回来时窗口拿到焦点，也再问一次）
  effect(() => {
    if (settings()) untracked(refreshSettings);
  });
  return (
    <Window
      id="settings"
      kind="normal"
      title="Mark 设置"
      titleBar={{ style: "hidden", height: SETTINGS.bar }}
      resizable={false}
      minimizable={false}
      maximizable={false}
      workspaces="all"
      open={settings()}
      onOpenChange={(e) => {
        if (!e.open) closeSettings();
      }}
      onFocusChange={(e) => {
        if (!e.focused) return cancelRecording();
        refreshSettings();
      }}
      closeOnEscape={false}
      defaultPosition="center"
      defaultSize={{ width: SETTINGS.w, height: SETTINGS.h }}
    >
      <SettingsPage />
    </Window>
  );
}

