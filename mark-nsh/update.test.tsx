/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（preview.update 换上不联网的更新源替身，做过的步骤记在 Storage "mock.update"）。
 * [OUTPUT]: 验证应用内更新：没有新版本（检查更新说已是最新）；有新版本（两处齿轮与「关于」上一个小点，写版本与更新内容，更新带进度、核对签名后装）；
 *           下载失败、清单签名不对、下好的包校验不过、新版本的签名与这台的 Mark 不同（请从源码构建更新）各说一句且不装；
 *           拾取中下好了就等，退出拾取才装；换每夜版渠道即按新渠道查，没配每夜版时不显示渠道、只查正式版；开发运行不查、不联网。
 * [POS]: update.ts 与设置「关于」一节的端到端回归。macOS 上真的签名核对见 os/src/update.rs 的测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

type Fake = { channels?: boolean; version?: string; notes?: string; fail?: string; steps?: number };
const ops = (app: App): string[] => JSON.parse(app.storage()["mock.update"] ?? "[]");
const line = (app: App) => app.accessibility("settings-update-line")?.name ?? "";

async function mark(update?: Fake, storage: Record<string, string> = {}) {
  const app = await open("./Preview.tsx", {
    platform: "macos",
    storage: { "preview.seed": "none", ...(update ? { "preview.update": JSON.stringify(update) } : {}), ...storage },
  });
  await app.waitFor("handle");
  await app.wait(300);
  return app;
}
async function about(app: App) {
  await app.keyboard.press("mod+,");
  await app.waitFor("settings-page");
  await app.waitFor("settings-update-line");
}
const NEW = { version: "0.5.0", notes: "粘贴图片能看大图；粒度小签更清楚" };

test("没有新版本：启动时查一次，齿轮上没有点；点「检查更新」说已是最新", async () => {
  const app = await mark({});
  await app.waitUntil(() => ops(app).length > 0);
  expect(ops(app)).toEqual(["check:stable"]); // 启动时只查这一次
  await about(app);
  expect(line(app)).toBe("已是最新版本");
  expect(app.shows("settings-about-dot")).toBe(false);
  await app.press("settings-check-update");
  await app.waitUntil(() => ops(app).length === 2);
  expect(line(app)).toBe("已是最新版本");
});

test("有新版本：齿轮与「关于」上一个小点，写版本与更新内容；更新带进度，核对签名后装", async () => {
  const app = await mark(NEW);
  await app.hover("handle");
  await app.press("review");
  await app.waitFor("review-settings-dot");
  await app.press("review-settings");
  await app.waitFor("settings-page");
  expect(app.shows("settings-about-dot")).toBe(true);
  expect(line(app)).toBe("有新版本 0.5.0");
  await app.press("settings-update-notes");
  expect(app.texts()).toContain(NEW.notes);
  await app.press("settings-update");
  await app.waitFor("settings-update-progress");
  expect(line(app)).toMatch(/^正在下载 0\.5\.0/);
  await app.waitUntil(() => ops(app).includes("install"));
  expect(ops(app)).toEqual(["check:stable", "download", "signer", "install"]);
  expect(line(app)).toBe("正在安装 0.5.0，马上重启");
});

test("下载失败：说一句、不装，可以再试一次", async () => {
  const app = await mark({ ...NEW, fail: "download" });
  await about(app);
  await app.press("settings-update");
  await app.waitUntil(() => line(app).startsWith("下载没成功"));
  expect(line(app)).toBe("下载没成功，还在用当前版本");
  expect(ops(app)).not.toContain("install");
  expect(app.shows("settings-update-retry")).toBe(true);
  expect(app.shows("settings-about-dot")).toBe(true); // 新版本还在
});

test("签名不对：清单签名不对时查不出新版本，下好的包校验不过时不装", async () => {
  const forged = await mark({ ...NEW, fail: "signature" });
  await about(forged);
  await forged.press("settings-check-update");
  await forged.waitUntil(() => line(forged) === "新版本的签名对不上，没有更新");
  expect(forged.shows("settings-about-dot")).toBe(false);

  const bad = await mark({ ...NEW, fail: "badfile" });
  await about(bad);
  await bad.press("settings-update");
  await bad.waitUntil(() => line(bad) === "下载的新版本没通过校验，还在用当前版本");
  expect(ops(bad)).not.toContain("signer");
  expect(ops(bad)).not.toContain("install");
});

test("macOS：新版本的签名与这台的 Mark 不同，不装，说请从源码构建更新", async () => {
  const app = await mark({ ...NEW, fail: "signer" });
  await about(app);
  await app.press("settings-update");
  await app.waitUntil(() => ops(app).includes("signer"));
  await app.waitUntil(() => line(app).endsWith("请从源码构建更新"));
  expect(ops(app)).not.toContain("install");
  expect(app.shows("settings-update-retry")).toBe(false); // 再试也一样，不给按钮
});

test("拾取中下好了就等，退出拾取才装", async () => {
  const app = await mark({ ...NEW, steps: 6 });
  await about(app);
  await app.press("settings-update");
  await app.press("pick"); // 下载途中开始标注
  await app.waitUntil(() => line(app).includes("标完这一条就重启更新"));
  expect(ops(app)).not.toContain("install");
  await app.wait(500);
  expect(ops(app)).not.toContain("install");
  await app.keyboard.press("escape"); // 退出拾取
  await app.waitUntil(() => ops(app).includes("install"));
});

test("换成每夜版渠道：存下来，并按新渠道查一次", async () => {
  const app = await mark({});
  await about(app);
  await app.press("updateChannel-nightly");
  await app.waitUntil(() => ops(app).includes("check:nightly"));
  expect(JSON.parse(app.storage()["mark.settings"]).channel).toBe("nightly");
});

test("没配每夜版（发布包现在的样子）：不显示渠道，存过每夜版也只查正式版", async () => {
  const app = await mark({ channels: false }, { "mark.settings": JSON.stringify({ channel: "nightly" }) });
  await app.waitUntil(() => ops(app).length > 0);
  expect(ops(app)).toEqual(["check:stable"]);
  await about(app);
  expect(app.shows("updateChannel-nightly")).toBe(false);
});

test("开发运行不查更新、不联网：设置里写明", async () => {
  const app = await mark();
  await about(app);
  expect(line(app)).toBe("开发版不检查更新");
  expect(app.shows("settings-check-update")).toBe(false);
  expect(app.requests()).toEqual([]);
});
