/**
 * [INPUT]: 依赖 nsh/test、prefs 的快捷键写法与冲突规则、录制与读写设置，NSH Storage、platform。
 * [OUTPUT]: 验证设置的规则：按键事件按物理键位写成快捷键（只按修饰键时不算），规范写法让 ⌘ 与 mod 是同一个；
 *           单按一个键、只带 ⇧、与 Mark 自己的键或系统常用键（截屏、聚焦搜索、拷贝……）相同都不收并写原因；录制收下合法的、Esc 作废；
 *           读设置时认不得或冲突的项回到默认；截图快捷键默认 ⌥⌘A，与开始标注互不相同；听写语言选中的排前面。
 * [POS]: 设置的单测。设置窗口的端到端在 settings.test.tsx。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { platform, Storage } from "nsh";
import { expect, test } from "nsh/test";
import { canonical, conflictOf, DEFAULTS, langsOf, loadPrefs, prefs, recordError, recording, recordInto, savePrefs, strokeOf, takeStroke } from "./prefs";

const mac = platform.os === "macos";
const mods = (m: Partial<{ control: boolean; alt: boolean; shift: boolean; platform: boolean }> = {}) => ({
  control: false,
  alt: false,
  shift: false,
  platform: false,
  altGraph: false,
  ...m,
});
const ev = (code: string, key: string, m: Parameters<typeof mods>[0] = {}) => ({ code, key, modifiers: mods(m) });

test("按键按物理键位写成快捷键，只按修饰键时还在等主键", () => {
  const cmd = mac ? { platform: true } : { control: true };
  expect(strokeOf(ev("KeyK", "k", { ...cmd, shift: true }))).toBe("shift+mod+k");
  // 换了键盘布局（键上印的是别的字），也按键位认
  expect(strokeOf(ev("KeyM", "µ", { ...cmd, alt: true }))).toBe("alt+mod+m");
  expect(strokeOf(ev("Digit1", "!", { ...cmd, shift: true }))).toBe("shift+mod+1");
  expect(strokeOf(ev("Comma", ",", cmd))).toBe("mod+,");
  expect(strokeOf(ev("F5", "F5", {}))).toBe("f5");
  expect(strokeOf(ev("ShiftLeft", "Shift", { shift: true }))).toBe(null);
  expect(strokeOf(ev(mac ? "MetaLeft" : "ControlLeft", mac ? "Meta" : "Control", cmd))).toBe(null);
});

test("规范写法：⌘ 与 mod、修饰键的次序都不影响比较", () => {
  expect(canonical("mod+alt+m")).toBe(canonical("alt+mod+m"));
  expect(canonical(mac ? "cmd+option+m" : "ctrl+alt+m")).toBe(canonical("mod+alt+m"));
  expect(canonical("Mod+Shift+K")).toBe("shift+mod+k");
});

test("冲突：单按一个键、只带 ⇧、Mark 自己的键与系统常用键都不收", () => {
  expect(conflictOf("k", "start")).toContain("单按一个键");
  expect(conflictOf("shift+k", "start")).toContain("单按一个键");
  expect(conflictOf("mod+z", "start")).toBe("已是Mark 的「撤销」");
  expect(conflictOf("mod+,", "start")).toBe("已是Mark 的「设置」");
  expect(conflictOf("mod+c", "start")).toContain("冲突");
  if (mac) {
    expect(conflictOf("mod+shift+4", "start")).toBe("与系统的「截屏」冲突");
    expect(conflictOf("mod+space", "start")).toBe("与系统的「聚焦搜索」冲突");
    expect(conflictOf("ctrl+space", "start")).toBe("与系统的「切换输入法」冲突");
  } else {
    expect(conflictOf("alt+tab", "start")).toBe("与系统的「切换窗口」冲突");
    expect(conflictOf("cmd+e", "start")).toBe("Win 键的组合归系统");
  }
  expect(conflictOf("mod+alt+m", "start")).toBe(null);
  expect(conflictOf("mod+shift+k", "start")).toBe(null);
  expect(conflictOf("ctrl+alt+k", "start")).toBe(null);
});

test("录制：冲突的写原因并接着录，合法的收下并存起来，Esc 作废", async () => {
  await Storage.removeItem("mark.settings");
  await loadPrefs();
  recordInto("start");
  expect(recording()).toBe("start");
  takeStroke("mod+z");
  expect(recording()).toBe("start");
  expect(recordError()?.text).toContain("已是Mark 的「撤销」");
  takeStroke("mod+shift+k");
  expect(recording()).toBe(null);
  expect(recordError()).toBe(null);
  expect(prefs().start).toBe("shift+mod+k");
  expect(JSON.parse((await Storage.getItem("mark.settings"))!).start).toBe("shift+mod+k");
  recordInto("start");
  takeStroke("escape");
  expect(recording()).toBe(null);
  expect(prefs().start).toBe("shift+mod+k");
  savePrefs({ start: DEFAULTS.start });
});

test("读设置：认不得或冲突的项回到默认，其余照旧", async () => {
  await Storage.setItem("mark.settings", JSON.stringify({ start: "mod+c", talk: "shift", lang: "en-US" }));
  await loadPrefs();
  expect(prefs()).toEqual({ ...DEFAULTS, lang: "en-US" });
  await Storage.setItem("mark.settings", "{坏了");
  await loadPrefs();
  expect(prefs()).toEqual(DEFAULTS);
  await Storage.removeItem("mark.settings");
});

test("截图快捷键：默认 ⌥⌘A；与开始标注互不相同，各自读写", async () => {
  await Storage.removeItem("mark.settings");
  await loadPrefs();
  expect(prefs().shot).toBe("mod+alt+a");
  expect(conflictOf("mod+alt+m", "shot")).toBe("已是 Mark 的「开始标注」");
  expect(conflictOf("mod+alt+a", "start")).toBe("已是 Mark 的「截图」");
  if (mac) expect(conflictOf("mod+shift+5", "shot")).toBe("与系统的「截屏」冲突");
  recordInto("shot");
  takeStroke("mod+alt+s");
  expect(prefs().shot).toBe("alt+mod+s");
  expect(prefs().start).toBe(DEFAULTS.start);
  // 存下的截图键与开始标注撞了：截图回到默认
  await Storage.setItem("mark.settings", JSON.stringify({ start: "mod+alt+k", shot: "mod+alt+k" }));
  await loadPrefs();
  expect(prefs().start).toBe("mod+alt+k");
  expect(prefs().shot).toBe(DEFAULTS.shot);
  await Storage.removeItem("mark.settings");
  await loadPrefs();
});

test("听写语言：选中的排前面，另一个兜底", () => {
  expect(langsOf("zh-CN")).toEqual(["zh-CN", "en-US"]);
  expect(langsOf("en-US")).toEqual(["en-US", "zh-CN"]);
});
