/**
 * [INPUT]: 依赖 nsh/test、prefs 的快捷键写法与冲突规则、录制与读写设置，NSH Storage、platform。
 * [OUTPUT]: 验证设置的规则：按键事件按物理键位写成快捷键（只按修饰键时不算），规范写法让 ⌘ 与 mod 是同一个；
 *           单按一个键、只带 ⇧、与 Mark 自己的键或系统常用键（截屏、聚焦搜索、拷贝……）相同都不收并写原因；录制收下合法的、Esc 作废；
 *           读设置时认不得或冲突的项回到默认（旧版存在最外层的两个键照读）；截图快捷键默认 ⌥W（Windows Ctrl+Alt+A），与开始标注互不相同，macOS 上存着旧默认 ⌥⌘A 的换成 ⌥W；
 *           八个全局的默认互不相同、交出去默认 ⌥⌘C（Windows Ctrl+Alt+C，旧设置存着空串自动升级，新设置主动清除后保留空串）、其余三个先不设，截图里七个工具键按首字母；冲突分范围（截图里可单按，不撞固定键、别的工具与全局的）；清除即未设置，恢复默认被占时不换并写原因；听写语言选中的排前面。
 * [POS]: 设置的单测。设置窗口的端到端在 settings.test.tsx。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { keymap, platform, Storage } from "nsh";
import { expect, test } from "nsh/test";
import {
  canonical,
  clearKey,
  conflictOf,
  DEFAULT_KEYS,
  DEFAULTS,
  keyLabel,
  langsOf,
  loadPrefs,
  prefs,
  recordError,
  recording,
  recordInto,
  resetKey,
  savePrefs,
  SHORTCUTS,
  strokeOf,
  takeStroke,
} from "./prefs";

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
  expect(prefs().keys.start).toBe("shift+mod+k");
  expect(JSON.parse((await Storage.getItem("mark.settings"))!).keys.start).toBe("shift+mod+k");
  recordInto("start");
  takeStroke("escape");
  expect(recording()).toBe(null);
  expect(prefs().keys.start).toBe("shift+mod+k");
  resetKey("start");
  expect(prefs().keys.start).toBe(DEFAULT_KEYS.start);
});

test("读设置：认不得或冲突的项回到默认，其余照旧", async () => {
  await Storage.setItem("mark.settings", JSON.stringify({ keys: { start: "mod+c", shape: 7 }, talk: "shift", lang: "en-US" }));
  await loadPrefs();
  expect(prefs()).toEqual({ ...DEFAULTS, lang: "en-US" });
  await Storage.setItem("mark.settings", "{坏了");
  await loadPrefs();
  expect(prefs()).toEqual(DEFAULTS);
  await Storage.removeItem("mark.settings");
});

test("截图快捷键：默认 ⌥W；与开始标注互不相同，各自读写", async () => {
  await Storage.removeItem("mark.settings");
  await loadPrefs();
  expect(prefs().keys.shot).toBe(mac ? "alt+w" : "mod+alt+a");
  expect(conflictOf("mod+alt+m", "shot")).toBe("已是 Mark 的「开始标注」");
  expect(conflictOf(DEFAULT_KEYS.shot, "start")).toBe("已是 Mark 的「截图」");
  if (mac) expect(conflictOf("mod+shift+5", "shot")).toBe("与系统的「截屏」冲突");
  recordInto("shot");
  takeStroke("mod+alt+s");
  expect(prefs().keys.shot).toBe("alt+mod+s");
  expect(prefs().keys.start).toBe(DEFAULT_KEYS.start);
  // 旧版存在最外层的开始标注与截图照读；截图键与开始标注撞了：截图回到默认
  await Storage.setItem("mark.settings", JSON.stringify({ start: "mod+alt+k", shot: "mod+alt+k" }));
  await loadPrefs();
  expect(prefs().keys.start).toBe("alt+mod+k");
  expect(prefs().keys.shot).toBe(DEFAULT_KEYS.shot);
  await Storage.removeItem("mark.settings");
  await loadPrefs();
});

test("听写语言：选中的排前面，另一个兜底", () => {
  expect(langsOf("zh-CN")).toEqual(["zh-CN", "en-US"]);
  expect(langsOf("en-US")).toEqual(["en-US", "zh-CN"]);
});

test("默认：八个全局的互不相同、不撞系统；交出去默认 ⌥⌘C，其余三个先不设；截图里七个工具键按首字母", async () => {
  await Storage.removeItem("mark.settings");
  await loadPrefs();
  const keys = prefs().keys;
  const set = SHORTCUTS.filter((k) => keys[k.name]);
  for (const k of set) expect(conflictOf(keys[k.name], k.name)).toBe(null);
  expect(new Set(set.map((k) => canonical(keys[k.name]))).size).toBe(set.length);
  expect(keys.handOff).toBe("mod+alt+c");
  expect(keyLabel("handOff")).toBe(keymap.label("mod+alt+c"));
  for (const name of ["pinClip", "newGroup", "library"] as const) {
    expect(keys[name]).toBe("");
    expect(keyLabel(name)).toBe("");
  }
  expect([keys.shape, keys.arrow, keys.pen, keys.text, keys.number, keys.mosaic, keys.eraser]).toEqual(["r", "a", "p", "t", "n", "m", "e"]);
});

test("冲突分范围：全局的要带修饰键；截图里的可以单按，但不能撞截图里固定的键、别的工具或全局的", async () => {
  await Storage.removeItem("mark.settings");
  await loadPrefs();
  // 全局：单按不行，撞了别的全局的或截图里的工具键也不行
  expect(conflictOf("k", "handOff")).toContain("单按一个键");
  expect(conflictOf(DEFAULT_KEYS.shot, "handOff")).toBe("已是 Mark 的「截图」");
  expect(conflictOf("alt+shift+mod+m", "library")).toBe("已是 Mark 的「文字标注」");
  expect(conflictOf("mod+alt+k", "handOff")).toBe(null);
  // 截图里：单按可以；撞别的工具、固定的键、全局的都不行
  expect(conflictOf("k", "shape")).toBe(null);
  expect(conflictOf("a", "shape")).toBe("已是 Mark 的「箭头」");
  expect(conflictOf("enter", "shape")).toBe("截图里已是「复制」");
  expect(conflictOf("mod+z", "pen")).toBe("截图里已是「撤销」");
  expect(conflictOf("left", "pen")).toBe("截图里已是「挪选区」");
  expect(conflictOf(DEFAULT_KEYS.shot, "pen")).toBe("已是 Mark 全局的「截图」");
  // 全局的不能挡住截图里的工具键
  savePrefs({ keys: { ...prefs().keys, pen: "alt+mod+k" } });
  expect(conflictOf("mod+alt+k", "handOff")).toBe("截图里已是「画笔」");
  await Storage.removeItem("mark.settings");
  await loadPrefs();
});

test("清除与恢复默认：清除即未设置并存下；默认的键被别的占了就不恢复，写原因", async () => {
  await Storage.removeItem("mark.settings");
  await loadPrefs();
  clearKey("shot");
  expect(prefs().keys.shot).toBe("");
  expect(JSON.parse((await Storage.getItem("mark.settings"))!).keys.shot).toBe("");
  await loadPrefs();
  expect(prefs().keys.shot).toBe("");
  // 截图的默认 ⌥W 让开始标注占了：恢复默认不换，写一句
  recordInto("start");
  takeStroke(DEFAULT_KEYS.shot);
  expect(prefs().keys.start).toBe("alt+mod+a");
  resetKey("shot");
  expect(prefs().keys.shot).toBe("");
  expect(recordError()?.name).toBe("shot");
  expect(recordError()?.text).toContain("已是 Mark 的「开始标注」");
  resetKey("start");
  resetKey("shot");
  expect(prefs().keys.start).toBe(DEFAULT_KEYS.start);
  expect(prefs().keys.shot).toBe(DEFAULT_KEYS.shot);
  expect(recordError()).toBe(null);
  // 截图里的工具键录成别的、清掉
  recordInto("eraser");
  takeStroke("x");
  expect(prefs().keys.eraser).toBe("x");
  clearKey("eraser");
  expect(prefs().keys.eraser).toBe("");
  await Storage.removeItem("mark.settings");
  await loadPrefs();
});

test("交出去默认 ⌥⌘C：旧设置里存着空串自动升级，自定义照旧；主动清除后跨启动保持未设置", async () => {
  // 旧版（无 v 字段）存着 handOff: ""：升级到默认 mod+alt+c
  await Storage.setItem("mark.settings", JSON.stringify({ keys: { handOff: "" } }));
  await loadPrefs();
  expect(prefs().keys.handOff).toBe("mod+alt+c");
  // 旧版里用户自己改过的键：照旧保留
  await Storage.setItem("mark.settings", JSON.stringify({ keys: { handOff: "alt+mod+h" } }));
  await loadPrefs();
  expect(prefs().keys.handOff).toBe("alt+mod+h");
  // 新版里主动清除：带版本号存下，重启后保持未设置
  clearKey("handOff");
  expect(prefs().keys.handOff).toBe("");
  await loadPrefs();
  expect(prefs().keys.handOff).toBe("");
  // 恢复默认回到 mod+alt+c
  resetKey("handOff");
  expect(prefs().keys.handOff).toBe("mod+alt+c");
  await Storage.removeItem("mark.settings");
  await loadPrefs();
});

test("macOS 上存着旧的截图默认 ⌥⌘A / ⌥⇧⌘A：当作没改过，换成 ⌥W / ⌥⇧W；改成别的照旧", async () => {
  if (!mac) return;
  await Storage.setItem("mark.settings", JSON.stringify({ keys: { shot: "mod+alt+a", shotPin: "alt+shift+mod+a", start: "mod+alt+j" } }));
  await loadPrefs();
  expect(prefs().keys.shot).toBe("alt+w");
  expect(prefs().keys.shotPin).toBe("alt+shift+w");
  expect(prefs().keys.start).toBe("alt+mod+j");
  await Storage.setItem("mark.settings", JSON.stringify({ keys: { shot: "mod+alt+s" } }));
  await loadPrefs();
  expect(prefs().keys.shot).toBe("alt+mod+s");
  await Storage.removeItem("mark.settings");
});
