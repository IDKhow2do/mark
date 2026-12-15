/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（空白替身），0.3 版 NSH Storage 里的项目与最早的 batch 键。
 * [OUTPUT]: 验证旧草稿和最近复制各成一个项目文件夹，原文、坐标、批注都在；只导入一次，旧键不删。
 * [POS]: 旧数据迁移的回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const draft = {
  id: "a1",
  name: "机械设计",
  items: [
    { n: 1, kind: "点", where: "模型", detail: "窗口内 (21, 31)", say: "这里加一个支架", rect: { x: 121, y: 231, w: 0, h: 0 } },
    {
      n: 2,
      kind: "元素",
      where: "样例 · 导出",
      say: "导出改成主按钮",
      detail: "",
      rect: { x: 300, y: 80, w: 64, h: 24 },
      target: { app: "样例", pid: 512, role: "AXButton", controlName: "导出", identifier: "exportButton" },
    },
  ],
};
const copied = {
  id: "b2",
  copiedAt: Date.parse("2026-12-10T08:00:00Z"),
  items: [{ n: 1, kind: "文字", where: "编辑器", detail: "选区", say: "精简", quote: "自动检查 → 查看差异" }],
};
const empty = { id: "c3", items: [] };
// 项目列表：把手的「历史」打开当前组，再回到全部项目
async function openList(app: App) {
  await app.hover("handle");
  await app.waitFor("history");
  await app.press("history");
  await app.waitFor("back");
  await app.press("back");
}

test("0.3 版的项目与最近复制导入为文件夹，只导一次", async () => {
  const storage = { "preview.seed": "none", "mark.capsules.v2": JSON.stringify([draft, copied, empty]) };
  const app = await open("./Preview.tsx", { platform: "macos", storage });
  await app.waitFor("text:已把 2 个旧项目导入文件夹");
  expect(app.storage()["mark.imported"]).toBeDefined();
  expect(app.storage()["mark.capsules.v2"]).toBe(storage["mark.capsules.v2"]); // 旧键原样保留
  await openList(app);
  await app.waitFor("project-机械设计");
  await app.press("project-机械设计");
  await app.waitFor("text:这里加一个支架");
  expect(app.texts()).toContain("按钮 · 导出");
  expect(app.texts()).toContain("导出改成主按钮");
  await app.press("back");
  await app.press("project-精简");
  await app.waitFor("text:“自动检查 → 查看差异”");

  // 已导入过：同样的旧数据不会再导一遍
  const again = await open("./Preview.tsx", {
    platform: "macos",
    storage: { ...storage, "mark.imported": "2026-12-14T00:00:00.000Z" },
  });
  await again.waitFor("handle");
  await again.wait(200);
  expect(again.texts().join("|").includes("导入")).toBe(false);
});

test("更早的 batch 键也能导入", async () => {
  const app = await open("./Preview.tsx", {
    platform: "macos",
    storage: { "preview.seed": "none", batch: JSON.stringify(draft.items) },
  });
  await app.waitFor("text:已把 1 个旧项目导入文件夹");
  await openList(app);
  await app.waitFor("project-这里加一个支架");
});
