/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身；preview.permissions 假装几项授权、preview.folder 选文件夹的结果、preview.loginFails 开机启动改不了、
 *           Storage "mark.settings" 预置设置、"mock.login" 开机启动的现状）。
 * [OUTPUT]: 验证设置窗口：⌘, 打开（面板底部与审阅下拉的齿轮也能开），五节都在；存储位置走换批注文件夹的同一套流程；
 *           开始标注的快捷键可录：冲突的写原因、Esc 取消、恢复默认；设置跨启动保留，把手提示跟着换；按住说话 ⌃ / fn 二选一并持久；
 *           缺的授权有「去开启」并打开对应的系统设置；开机启动开关与改不了时的原因；听写语言；关于里的版本与源码链接。
 * [POS]: 设置的端到端回归。规则的单测在 prefs.test.ts；系统级快捷键真的换没换、开机启动真的写没写进系统，要在装好的 Mark 上看。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const TIP = 400; // duration-tooltip
const journal = (app: App) => JSON.parse(app.storage()["mock.journal"] ?? "[]") as { op: string; args: any }[];
const ops = (app: App, op: string) => journal(app).filter((j) => j.op === op).map((j) => j.args);
const saved = (app: App) => JSON.parse(app.storage()["mark.settings"] ?? "{}");

async function mark(storage: Record<string, string> = {}) {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.seed": "none", ...storage } });
  await app.waitFor("handle");
  await app.wait(300);
  return app;
}
async function settings(storage: Record<string, string> = {}) {
  const app = await mark(storage);
  await app.keyboard.press("mod+,");
  await app.waitFor("settings-page");
  return app;
}
async function tipOf(app: App) {
  await app.hover("handle");
  await app.hover("pick");
  await app.wait(TIP * 1.5);
  await app.waitFor("tip");
}

test("⌘, 打开设置：五节都在，存储位置、快捷键、权限、通用、关于", async () => {
  const app = await settings();
  for (const id of ["settings-storage", "settings-shortcuts", "settings-permissions", "settings-general", "settings-about"]) expect(app.shows(id)).toBe(true);
  expect(app.texts()).toContain("~/Mark");
  expect(app.texts()).toContain("⌥⌘M");
  for (const kind of ["accessibility", "screen", "microphone", "speech"]) expect(app.shows(`permit-${kind}-on`)).toBe(true);
  expect(app.texts()).toContain("0.4.0（6） · 开发版");
  // 再按一次不开第二扇
  await app.keyboard.press("mod+,");
  expect(app.count("settings-page")).toBe(1);
});

test("面板底部与审阅下拉的齿轮也能打开设置", async () => {
  const app = await mark();
  await app.hover("handle");
  await app.waitFor("history");
  await app.press("history");
  await app.waitFor("openSettings");
  await app.press("openSettings");
  await app.waitFor("settings-page");

  const again = await mark();
  await again.hover("handle");
  await again.waitFor("review");
  await again.press("review");
  await again.waitFor("review-settings");
  await again.press("review-settings");
  await again.waitFor("settings-page");
  expect(again.shows("review-panel")).toBe(false);
});

test("录快捷键：冲突的写原因并接着录，Esc 取消，录制中 ⌘Z 不撤销", async () => {
  const app = await settings();
  await app.press("key-start");
  await app.waitFor("text:按下新的组合键…");
  // ⌘Z 是 Mark 的撤销：交给录制，写原因，不撤销
  await app.keyboard.press("mod+z");
  await app.waitFor("key-start-error");
  expect(app.texts()).toContain("⌘Z 已是Mark 的「撤销」");
  expect(app.texts()).toContain("按下新的组合键…");
  await app.keyboard.press("mod+,");
  expect(app.texts()).toContain("⌘, 已是Mark 的「设置」");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.texts().includes("按下新的组合键…"));
  expect(app.texts()).toContain("⌥⌘M");
  expect(app.storage()["mark.settings"]).toBe(undefined);
});

test("设置跨启动保留：把手提示跟着换，恢复默认后回到 ⌥⌘M", async () => {
  const app = await settings({ "mark.settings": JSON.stringify({ start: "shift+mod+k", talk: "fn", lang: "en-US" }) });
  expect(app.texts()).toContain("⇧⌘K");
  expect(app.accessibility("talkKey-fn")?.checked).toBe("true");
  expect(app.accessibility("lang-en-US")?.checked).toBe("true");
  await app.press("reset-start");
  await app.waitUntil(() => saved(app).start === "mod+alt+m");
  expect(app.texts()).toContain("⌥⌘M");
  expect(app.shows("reset-start")).toBe(false);
  await tipOf(app);
  expect(app.texts()).toContain("⌥⌘M");

  const before = await mark({ "mark.settings": JSON.stringify({ start: "shift+mod+k" }) });
  await tipOf(before);
  expect(before.texts()).toContain("⇧⌘K");
});

test("按住说话 ⌃ / fn 二选一，听写语言二选一，都存起来", async () => {
  const app = await settings();
  expect(app.accessibility("talkKey-control")?.checked).toBe("true");
  await app.press("talkKey-fn");
  await app.waitUntil(() => saved(app).talk === "fn");
  expect(app.texts()).toContain("拾取中单独按住 · ⌥ ⇧ ⌘ 已是拾取手势");
  await app.press("lang-en-US");
  await app.waitUntil(() => saved(app).lang === "en-US");
  expect(app.accessibility("lang-en-US")?.checked).toBe("true");
});

test("权限：缺的写「去开启」，点了打开对应的系统设置", async () => {
  const app = await settings({ "preview.permissions": JSON.stringify({ microphone: false, speech: false }) });
  expect(app.shows("permit-accessibility-on") && app.shows("permit-screen-on")).toBe(true);
  expect(app.shows("permit-microphone-open") && app.shows("permit-speech-open")).toBe(true);
  await app.press("permit-microphone-open");
  await app.press("permit-speech-open");
  expect(ops(app, "openPermissionSettings")).toEqual(["microphone", "speech"]);
});

test("开机启动：开关写进系统；改不了时写原因并退回", async () => {
  const app = await settings();
  await app.waitUntil(() => app.enabled("loginItem"));
  expect(app.accessibility("loginItem")?.checked).toBe("false");
  await app.press("loginItem");
  await app.waitUntil(() => app.storage()["mock.login"] === "1");
  expect(app.accessibility("loginItem")?.checked).toBe("true");

  const dev = await settings({ "preview.loginFails": "1" });
  await dev.waitUntil(() => dev.enabled("loginItem"));
  await dev.press("loginItem");
  await dev.waitFor("text:开发版不能开机启动，装好的 Mark 才行");
  expect(dev.accessibility("loginItem")?.checked).toBe("false");
});

test("存储位置：更改…走同一套换批注文件夹的流程，问搬不搬", async () => {
  const app = await settings({ "preview.seed": "", "preview.folder": "/Users/mark/别处" });
  await app.press("settings-changeRoot");
  await app.waitFor("rootSwitch");
  expect(ops(app, "chooseFolder")).toEqual(["/Users/mark/Mark"]);
  await app.press("rootSwitch");
  await app.waitFor("text:~/别处");
  expect(app.shows("rootAsk")).toBe(false);
  await app.press("settings-reveal");
  expect(ops(app, "reveal")).toEqual(["/Users/mark/别处"]);
});
