/**
 * [INPUT]: 依赖 prefs 的设置、录快捷键、冲突与开机启动，root 的换批注文件夹（changeRoot / rootAsk / rootPath / tilde），Library 的 RootAskBox，
 *           projects 的 reveal，system 的权限查询与打开系统设置，self 的部件登记，design 的组件与变量，NSH 的 appInfo、openUrl、keymap、platform 与 nsh/desktop 的 Window。
 * [OUTPUT]: 提供 SettingsWindow（设置窗口）与 SettingsPage（窗口里的内容，预览铺图用）。
 * [POS]: Mark 的设置：存储位置、快捷键（开始标注可录、按住说话 ⌃ / fn 二选一）、权限（四项的状态与去开启）、通用（开机启动、听写语言）、关于（版本、源码链接、许可）。
 *        一扇普通窗口（会激活 Mark，菜单栏出现 Mark 的菜单），纸面与面板同一套设计变量。⌘,、托盘、面板底部与审阅下拉的齿轮打开它（入口在 Mark.tsx 与各面板）。
 *        权限在窗口拿到焦点时重查（从系统设置回来就是新的）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { appInfo, effect, keymap, openUrl, platform, Scroll, signal, untracked, View, type JSX, type ViewRef } from "nsh";
import { Window } from "nsh/desktop";
import { Button, C, Icon, Keycap, Label, R, Segment, Separator, SP, Switch, T, Z } from "./design";
import { RootAskBox } from "./Library";
import type { PermissionKind } from "./os";
import { reveal } from "./projects";
import { changeRoot, rootAsk, rootPath, tilde } from "./root";
import { part } from "./self";
import {
  cancelRecording,
  closeSettings,
  DEFAULTS,
  LANG_LABEL,
  loginItem,
  prefs,
  recordError,
  recording,
  recordInto,
  resetPref,
  savePrefs,
  settings,
  startTaken,
  strokeOf,
  takeStroke,
  TALK_WHY,
  talkLabel,
  type Lang,
  type ShortcutName,
} from "./prefs";
import { os } from "./system";
import { PREFS, UNDO } from "./ui";

export const SETTINGS = { w: 480, h: 640, bar: 38 };
export const REPO = "https://github.com/IDKhow2do/mark";
const mac = platform.os === "macos";

// ---- 版式：一节一个小标题，下面一张卡片，卡片里一行一项 ----
function Section(p: { id: string; title: string; children: JSX.Element }) {
  return (
    <View testID={p.id} style={{ gap: SP.s8 }}>
      <Label size={T.caption} color={C.meta} weight={T.medium}>
        {p.title}
      </Label>
      <View style={{ borderRadius: R.card, borderWidth: 1, borderColor: C.line, backgroundColor: C.raised, paddingHorizontal: SP.s12 }}>{p.children}</View>
    </View>
  );
}
function Row(p: { label: string; hint?: string; children?: JSX.Element; last?: boolean }) {
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s12, minHeight: 48, paddingVertical: SP.s8 }}>
        <View style={{ flex: 1, gap: SP.s2 }}>
          <Label color={C.strong}>{p.label}</Label>
          {p.hint ? (
            <Label size={T.caption} color={C.meta} lines={2}>
              {p.hint}
            </Label>
          ) : null}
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

// ---- 快捷键：开始标注可录（截图上线后同样一行）；按住说话 ⌃ / fn 二选一 ----
function Recorder(p: { name: ShortcutName; label: string }) {
  let node: ViewRef | undefined;
  const now = () => prefs()[p.name];
  const on = () => recording() === p.name;
  const error = () => (recordError()?.name === p.name ? recordError()!.text : "");
  const taken = () => (p.name === "start" && !on() ? startTaken() : "");
  return (
    <View style={{ gap: SP.s4, paddingVertical: SP.s8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SP.s12 }}>
        <View style={{ flex: 1, gap: SP.s2 }}>
          <Label color={C.strong}>{p.label}</Label>
          <Label size={T.caption} color={C.meta}>
            {on() ? "按下新的组合键，Esc 取消" : "在任何应用里都能按"}
          </Label>
        </View>
        {now() !== DEFAULTS[p.name] && !on() ? <TextAction id={`reset-${p.name}`} label="恢复默认" action={() => resetPref(p.name)} /> : null}
        <Keycap
          id={`key-${p.name}`}
          label={`${p.label}的快捷键`}
          keys={keymap.label(now())}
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
      {error() || taken() ? (
        <Label id={`key-${p.name}-error`} size={T.caption} color={C.danger} lines={2}>
          {error() || taken()}
        </Label>
      ) : null}
    </View>
  );
}
function Shortcuts() {
  const ref = part("Settings.shortcuts", "设置 · 快捷键");
  return (
    <View ref={ref}>
      <Section id="settings-shortcuts" title="快捷键">
        <Recorder name="start" label="开始标注" />
        <Separator />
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
      </Section>
      <View style={{ paddingTop: SP.s4, paddingHorizontal: SP.s4 }}>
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

// ---- 关于：版本、源码、许可 ----
function About() {
  const ref = part("Settings.about", "设置 · 关于");
  const info = appInfo();
  const version = `${info.version ?? "0.0.0"}（${info.build ?? 0}）${info.development ? " · 开发版" : ""}`;
  return (
    <View ref={ref}>
      <Section id="settings-about" title="关于">
        <Row label="Mark" hint="在屏幕上圈出要改的地方，交给 Agent">
          <Label id="settings-version" size={T.caption} color={C.sub}>
            {version}
          </Label>
        </Row>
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

