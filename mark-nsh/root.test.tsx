/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身预置「官网改版」「设置页」两组；preview.folder 是选文件夹时「用户」选的路径，
 *           preview.syncedDocuments 假装开着 iCloud「桌面与文稿」同步）。
 * [OUTPUT]: 验证批注文件夹可以改：点路径或「更改…」开系统的选文件夹窗口（从现在的根目录开始），问一次搬不搬：
 *           搬过去时组都到新位置、当前组跟着换、路径显示成 ~；只换位置时原来的组留在原处、列表换成新位置的；
 *           选在 iCloud 云盘或同步中的「文稿」里先提醒，可仍然使用；取消选择什么都不变；「在访达中显示」打开根目录。
 * [POS]: 换根目录的端到端回归。根目录写进设置后跨启动保留、选过之后旧根目录搬家不再动它、真实的搬组与云盘判断由 os/ 的 Rust 测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const journal = (app: App) => JSON.parse(app.storage()["mock.journal"] ?? "[]") as { op: string; args: any }[];
const ops = (app: App, op: string) => journal(app).filter((j) => j.op === op).map((j) => j.args);

// 打开项目列表：把手的「历史」先打开当前组，左上角回到全部项目
async function projects(storage: Record<string, string> = {}) {
  const app = await open("./Preview.tsx", { platform: "macos", storage });
  await app.waitFor("handle");
  await app.wait(200);
  await app.hover("handle");
  await app.waitFor("history");
  await app.press("history");
  await app.waitFor("library");
  await app.press("back");
  await app.waitFor("project-官网改版");
  return app;
}

test("搬过去：组都到新位置，当前组跟着换，路径显示成 ~", async () => {
  const app = await projects({ "preview.folder": "/Users/mark/同步盘外/批注" });
  expect(app.texts()).toContain("~/Mark");
  await app.press("changeRoot");
  await app.waitFor("rootMove");
  expect(ops(app, "chooseFolder")).toEqual(["/Users/mark/Mark"]);
  expect(app.texts()).toContain("原来的 2 组也搬到「~/同步盘外/批注」吗？");
  await app.press("rootMove");
  await app.waitFor("text:~/同步盘外/批注");
  expect(ops(app, "setRoot")).toEqual(["/Users/mark/同步盘外/批注"]);
  expect(ops(app, "moveProjects")[0]).toMatchObject({ from: "/Users/mark/Mark", to: "/Users/mark/同步盘外/批注", moved: ["官网改版", "设置页"], left: [] });
  expect(app.shows("rootAsk")).toBe(false);
  expect(app.shows("project-官网改版") && app.shows("project-设置页")).toBe(true);
  expect(app.texts()).toContain("批注文件夹换到 ~/同步盘外/批注，搬过去 2 组");
  // 当前组跟着搬：进去看到的是新位置
  await app.press("project-官网改版");
  await app.waitFor("text:~/同步盘外/批注/官网改版");
});

test("只换位置：原来的组留在原处，列表换成新位置的（空的）", async () => {
  const app = await projects({ "preview.folder": "/Users/mark/别处" });
  await app.press("root"); // 点路径本身也能换
  await app.waitFor("rootSwitch");
  await app.press("rootSwitch");
  await app.waitFor("text:还没有项目");
  expect(ops(app, "moveProjects")).toEqual([]);
  expect(app.texts()).toContain("~/别处");
  expect(app.texts()).toContain("批注文件夹换到 ~/别处，原来的组留在原处");
});

test("选在 iCloud 云盘里：先提醒，可以重新选，也可以仍然使用", async () => {
  const icloud = "/Users/mark/Library/Mobile Documents/com~apple~CloudDocs/Mark";
  const app = await projects({ "preview.folder": icloud });
  await app.press("changeRoot");
  await app.waitFor("rootAnyway");
  expect(app.texts().some((t) => t.includes("在iCloud 云盘里"))).toBe(true);
  expect(ops(app, "setRoot")).toEqual([]);
  await app.press("rootCancel");
  await app.waitUntil(() => !app.shows("rootAsk"));
  expect(app.texts()).toContain("~/Mark");
  await app.press("changeRoot");
  await app.waitFor("rootAnyway");
  await app.press("rootAnyway");
  // 仍然使用之后照常问搬不搬
  await app.waitFor("rootMove");
  await app.press("rootMove");
  await app.waitFor("text:~/Library/Mobile Documents/com~apple~CloudDocs/Mark");
  expect(ops(app, "setRoot")).toEqual([icloud]);
});

test("开着「桌面与文稿」同步时 ~/Documents 也提醒；没开就不提醒", async () => {
  const synced = await projects({ "preview.folder": "/Users/mark/Documents/Mark", "preview.syncedDocuments": "1" });
  await synced.press("changeRoot");
  await synced.waitFor("rootAnyway");
  expect(synced.texts().some((t) => t.includes("iCloud 同步的「文稿」"))).toBe(true);
  const plain = await projects({ "preview.folder": "/Users/mark/Documents/Mark" });
  await plain.press("changeRoot");
  await plain.waitFor("rootMove");
  expect(plain.shows("rootAnyway")).toBe(false);
});

test("取消选择什么都不变；在访达中显示根目录", async () => {
  const app = await projects();
  await app.press("changeRoot");
  await app.wait(200);
  expect(ops(app, "chooseFolder").length).toBe(1);
  expect(app.shows("rootAsk")).toBe(false);
  expect(ops(app, "setRoot")).toEqual([]);
  await app.press("revealRoot");
  expect(ops(app, "reveal")).toEqual(["/Users/mark/Mark"]);
});
