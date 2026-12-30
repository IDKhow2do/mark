/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身预置「官网改版」三条、「设置页」一条）。
 * [OUTPUT]: 验证项目即文件夹：右上角关闭（文件夹页与列表页）、新建、改名、打开文件夹、复制提示词的内容、每条的图（点开看大图）、每条的复制与在访达中显示、改 / 删批注、粘贴图片挂到批注、继续添加、
 *           复制即交出去（当前组合上，下一条进新组）、列表行上的复制与在访达中显示、旧根目录搬到 ~/Mark、
 *           Esc 先退编辑再关面板；原先在把手下拉里的入口：把手的「历史」打开当前组，「交出去」复制提示词并亮对勾，
 *           「新建组」建一个空组；权限与设置在面板里。
 * [POS]: 项目面板的端到端回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const ROOT = "/Users/mark/Mark";
// 悬停把手展开，再按其中一个按钮
async function handle(app: App, button: string) {
  await app.hover("handle");
  await app.waitFor(button);
  await app.press(button);
}
// 打开项目列表：把手的「历史」先打开当前组，左上角回到全部项目
async function library(storage: Record<string, string> = {}) {
  const app = await open("./Preview.tsx", { platform: "macos", storage });
  await app.waitFor("handle");
  await app.wait(200);
  await handle(app, "history");
  await app.waitFor("library");
  await app.press("back");
  await app.waitFor("newProject");
  return app;
}
const journal = (app: App) => JSON.parse(app.storage()["mock.journal"] ?? "[]") as { op: string; args: any }[];
const created = (app: App) => journal(app).filter((j) => j.op === "createProject").map((j) => j.args as string);
const SURFACE = "surface-0000000000000001";

test("新建与改名", async () => {
  const app = await library();
  await app.waitFor("project-官网改版");
  await app.press("newProject");
  await app.waitFor("name"); // 新建后直接进入改名
  await app.clear("name");
  await app.type("name", "落地页");
  await app.submit("name");
  await app.waitFor("text:落地页");
  expect(app.texts()).toContain(`~/Mark/落地页`);
  await app.press("rename");
  await app.clear("name");
  await app.type("name", "落地页 v2");
  await app.press("rename");
  await app.waitFor("text:~/Mark/落地页 v2");
  await app.press("back");
  await app.waitFor("project-落地页 v2");
  expect(app.shows("project-落地页")).toBe(false);
});

test("打开文件夹与复制提示词", async () => {
  const app = await library();
  await app.press("project-官网改版");
  await app.waitFor("copyPrompt");
  await app.press("reveal");
  expect(journal(app)).toContainEqual({ op: "reveal", args: `${ROOT}/官网改版` });
  await app.press("copyPrompt");
  await app.waitFor("text:已复制「官网改版」的提示词"); // 不是当前组：复制它不动当前组
  const prompt = app.clipboard() ?? "";
  expect(prompt).toContain(`${ROOT}/官网改版/mark.md`);
  expect(prompt).toContain(`${ROOT}/官网改版/shots/`);
  expect(prompt).toContain("3 条");
});

test("每条右边：复制原话、在访达里选中这一条的文件", async () => {
  const app = await library();
  await app.press("project-官网改版");
  await app.waitFor("item-1");
  await app.press("copy-1");
  await app.waitFor("text:已复制第 1 条");
  const say = app.clipboard() ?? "";
  expect(say.length > 0).toBe(true);
  expect(app.texts()).toContain(say.split("\n")[0]);
  await app.press("locate-1");
  expect(journal(app)).toContainEqual({ op: "reveal", args: `${ROOT}/官网改版/items/001.json` });
});

test("历史里每条带它的图：有细节图的露出来，点开看大图并写是哪种图；没图的条不占地方", async () => {
  const app = await library();
  await app.press("project-官网改版");
  await app.waitFor("item-1");
  expect(app.shows("scene-1")).toBe(true);
  expect(app.shows("scene-2")).toBe(true);
  expect(app.shows("scene-3")).toBe(false); // 第 3 条没存图
  await app.press("scene-1");
  await app.waitFor("viewer");
  expect(app.texts()).toContain("细节图 · 1/1");
  await app.keyboard.press("escape");
  await app.waitFor("viewer", { state: "gone" });
  expect(app.shows("library")).toBe(true); // 看图时面板不收
});

test("改一条、删一条、继续添加", async () => {
  const app = await library();
  await app.press("project-官网改版");
  await app.waitFor("item-1");
  await app.press("text-1");
  await app.clear("say-1");
  await app.type("say-1", "按钮改成描边样式");
  await app.submit("say-1");
  await app.waitFor("text:按钮改成描边样式");
  await app.press("delete-2");
  await app.waitFor("text:删除？");
  expect(app.shows("item-2")).toBe(true); // 第一次只是确认
  await app.press("delete-2");
  await app.waitFor("item-2", { state: "gone" });
  expect(app.shows("item-3")).toBe(true); // 编号不重排
  // 继续添加：面板收起，开始拾取，新的一条记进这个项目
  await app.press("addMore");
  await app.waitFor("library", { state: "gone" });
  await app.touch([
    { id: 1, actions: [{ type: "down", target: "surface-0000000000000001", position: { x: 960, y: 540 } }, { type: "up" }] },
  ]);
  await app.type("note", "再加一条");
  await app.submit("note");
  await app.waitFor("pin-4");
  await app.keyboard.press("escape");
  await handle(app, "history");
  await app.waitFor("text:再加一条");
  expect(app.shows("item-4")).toBe(true);
});

test("编辑批注时粘贴图片：存进 shots/ 挂到这条，光标处插入指代，缩略图可去掉；粘文字照常插入", async () => {
  const app = await library({ "preview.clipboardImage": "1" });
  await app.press("project-官网改版");
  await app.press("text-1");
  await app.paste("say-1", { files: ["icons/Mark.png"] });
  await app.waitFor("text:已附上图片");
  expect(journal(app)).toContainEqual({ op: "clipboardImage", args: `${ROOT}/官网改版/shots/001-paste.png` });
  await app.paste("say-1", { files: ["icons/Mark.png"] });
  await app.waitFor("image-1-2");
  expect(app.value("say-1")).toContain("[图片 #1][图片 #2]");
  await app.paste("say-1", { text: "，再大一号" });
  expect(app.value("say-1")).toContain("，再大一号");
  await app.submit("say-1");
  await app.waitFor("text:" + app.texts().find((t) => t.endsWith("，再大一号"))!);
  expect(app.shows("image-1-1")).toBe(true); // 改字不会冲掉刚粘的图
  await app.hover("image-1-1");
  await app.press("unimage-1-1");
  await app.waitFor("image-1-1", { state: "gone" });
  expect(app.shows("image-1-2")).toBe(true);
  // 说明里的指代一起去掉，别的编号不变
  expect(app.texts().find((t) => t.endsWith("，再大一号"))).not.toContain("[图片 #1]");
  expect(app.texts().find((t) => t.endsWith("，再大一号"))).toContain("[图片 #2]");
});

test("文件夹页里什么都没选时粘贴：一张图自成一条；剪贴板里没图就不留空条", async () => {
  const app = await library({ "preview.clipboardImage": "1" });
  await app.press("project-设置页");
  await app.waitFor("item-1");
  await app.keyboard.press("mod+v");
  await app.waitFor("item-2");
  expect(app.texts()).toContain("粘贴的图片");
  expect(app.shows("image-2-1")).toBe(true);
  expect(journal(app)).toContainEqual({ op: "clipboardImage", args: `${ROOT}/设置页/shots/002-paste.png` });
});

test("文件夹页粘贴时剪贴板里没有图：提示一句，不多出一条", async () => {
  const app = await library();
  await app.press("project-设置页");
  await app.waitFor("item-1");
  await app.keyboard.press("mod+v");
  await app.waitFor("text:剪贴板里没有图片");
  expect(app.shows("item-2")).toBe(false);
});

test("Esc 先退出改名，再关面板", async () => {
  const app = await library();
  await app.press("project-设置页");
  await app.press("rename");
  await app.waitFor("name");
  await app.keyboard.press("escape");
  await app.waitFor("name", { state: "gone" });
  expect(app.shows("library")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("library", { state: "gone" });
});

test("把手上的入口：历史打开当前组，交出去复制提示词并亮一下对勾，新建组建一个空组", async () => {
  const app = await open("./Preview.tsx", { platform: "macos" });
  await app.waitFor("handle");
  await app.wait(200);
  await handle(app, "history");
  await app.waitFor("projectName"); // 直接是当前组的文件夹页
  await app.press("history"); // 再按一次收起
  await app.waitFor("library", { state: "gone" });
  await app.press("handoff");
  await app.waitFor("text:已复制，下一条进新组");
  expect(app.clipboard() ?? "").toContain("mark.md");
  await app.waitFor("label:已复制"); // 对勾
  await app.waitUntil(() => !app.shows("count")); // 交出去即合上这一组：件数归零
  await app.wait(1200); // 停留 1s 后换回
  expect(app.accessibility("handoff")?.label).toBe("交出去");
  await app.press("newGroup");
  await app.waitFor("text:之后的批注记在这里", { timeout: 2000 }).catch(() => undefined);
  expect(app.texts().some((t) => t.startsWith("新建组「批注"))).toBe(true);
  await app.waitUntil(() => !app.shows("count")); // 新组是空的，件数角标消失
  expect(app.enabled("handoff")).toBe(false); // 空组没什么可交出去
});

test("复制即交出去：当前组合上，下一条进新组（用时才建），拾取中交出去即退出拾取，撤销照常；以前的组在列表行上复制，不动当前组", async () => {
  const app = await open("./Preview.tsx", { platform: "macos" });
  await app.waitFor("handle");
  await app.wait(200);
  const before = created(app).length;
  await handle(app, "handoff");
  await app.waitFor("text:已复制，下一条进新组");
  expect(created(app).length).toBe(before); // 不先建空组
  // 记一条：进一个新组
  await app.press("pick");
  await app.touch([{ id: 1, actions: [{ type: "down", target: SURFACE, position: { x: 960, y: 540 } }, { type: "up" }] }]);
  await app.waitFor("note");
  await app.type("note", "进新组");
  await app.submit("note");
  await app.waitUntil(() => created(app).length === before + 1);
  const fresh = journal(app).filter((j) => j.op === "saveItem").at(-1)!;
  expect(fresh.args.say).toBe("进新组");
  expect(fresh.args.n).toBe(1); // 新组的第 1 条
  await app.keyboard.press("escape");
  // 拾取中交出去：复制完就退出拾取，不用再按 Esc
  await app.press("pick");
  await app.waitFor("hint"); // 拾取中：屏上有手势提示
  await handle(app, "handoff");
  await app.waitFor("text:已复制，下一条进新组");
  await app.waitFor("hint", { state: "gone" });
  // 撤销照常：删掉刚记下的这条
  await handle(app, "undo");
  await app.waitFor("text:撤销了第 1 条");
  // 列表里：当前组的行一直露着两个按钮；以前的组悬停才露出，复制它不改当前组、不进它的文件夹页
  await handle(app, "history");
  await app.waitFor("library");
  if (app.shows("back")) await app.press("back");
  await app.waitFor("project-官网改版");
  expect(app.shows("copyPrompt-官网改版")).toBe(false);
  await app.hover("project-官网改版");
  await app.waitFor("copyPrompt-官网改版");
  expect(app.accessibility("copyPrompt-官网改版")?.label).toBe("复制提示词");
  await app.press("copyPrompt-官网改版");
  await app.waitFor("text:已复制「官网改版」的提示词");
  expect(app.clipboard() ?? "").toContain(`${ROOT}/官网改版/mark.md`);
  expect(app.shows("projectName")).toBe(false); // 还在列表页
  await app.press("reveal-官网改版");
  expect(journal(app)).toContainEqual({ op: "reveal", args: `${ROOT}/官网改版` });
});

test("旧的 ~/Documents/Mark 启动时搬到 ~/Mark：提示一次，当前组跟着走", async () => {
  const app = await open("./Preview.tsx", {
    platform: "macos",
    storage: { "preview.legacyRoot": "1", "mark.current": "/Users/mark/Documents/Mark/官网改版" },
  });
  await app.waitFor("handle");
  await app.waitFor("text:批注文件夹已搬到 ~/Mark");
  expect(journal(app).filter((j) => j.op === "migrateRoot")).toEqual([
    { op: "migrateRoot", args: { from: "/Users/mark/Documents/Mark", to: ROOT } },
  ]);
  expect(app.storage()["mark.current"]).toBe(`${ROOT}/官网改版`);
  await handle(app, "history");
  await app.waitFor("text:~/Mark/官网改版"); // 当前组还是它，路径换到了新家
});

test("设置在面板里：快捷键写在列表页底部", async () => {
  const app = await library();
  await app.waitFor("settings");
  expect(app.texts().some((t) => t.includes("开始标注 ⌥⌘M") && t.includes("交出去 ⌥⌘C") && t.includes("⌘Z"))).toBe(true);
});

test("面板右上角有关闭：文件夹页与列表页都有，点了面板收起", async () => {
  // 文件夹页（把手的「历史」先打开当前组）
  const app = await open("./Preview.tsx", { platform: "macos" });
  await app.waitFor("handle");
  await app.wait(200);
  await handle(app, "history");
  await app.waitFor("library");
  await app.waitFor("closeLibrary");
  await app.press("closeLibrary");
  await app.waitUntil(() => !app.shows("library"));
  // 列表页
  const list = await library();
  await list.waitFor("closeLibrary");
  await list.press("closeLibrary");
  await list.waitUntil(() => !list.shows("library"));
});
