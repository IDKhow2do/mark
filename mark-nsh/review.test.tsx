/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx（替身系统层，无头 1920×1080 一块屏，从空白开始）。
 * [OUTPUT]: 验证把手上的审阅下拉：打开、右上角关闭、新的在上、种类与目标、缩略图、空组一行字、悬停出改字与删除（点两次确认）、
 *           点一行打开面板的文件夹页并指到那一条、长组只露 6 行可滚、底部打开文件夹页、
 *           Esc（先退改字再收）、点别处、指针离开把手与下拉才收（在两者之间来回不收，改字时不收）、贴底时放到把手上方。
 * [POS]: 审阅下拉的端到端回归。把手本身在 handle.test.tsx，面板在 library.test.tsx。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, open, test, type App } from "nsh/test";

const SURFACE = "surface-0000000000000001";
const LINGER = 280; // design/tokens.json 的 duration-linger
const ROW = 58; // Review.tsx 的 REVIEW.row

async function mark() {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.seed": "none" } });
  await app.waitFor("handle");
  await app.wait(300);
  return app;
}
const tap = (app: App, x: number, y: number) =>
  app.touch([{ id: 1, actions: [{ type: "down", target: SURFACE, position: { x, y } }, { type: "up" }] }]);
const sweep = (app: App, from: { x: number; y: number }, to: { x: number; y: number }) =>
  app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: SURFACE, position: from },
        { type: "move", position: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 } },
        { type: "move", position: to },
        { type: "up" },
      ],
    },
  ]);
// 记几条：单击选元素记一条，拖动框区域记一条，其余单击
async function note(app: App, says: string[]) {
  await app.press("pick");
  for (const [i, say] of says.entries()) {
    if (i === 1) await sweep(app, { x: 900, y: 500 }, { x: 1020, y: 585 });
    else await tap(app, 700 + 40 * i, 300 + 20 * i);
    await app.type("note", say);
    await app.submit("note");
    await app.waitFor("pin-" + (i + 1));
  }
  await app.keyboard.press("escape");
}
async function openReview(app: App) {
  await app.hover("handle");
  await app.waitFor("review");
  await app.press("review");
  await app.waitFor("review-panel");
}
const bounds = (app: App, id: string) => app.window(id).state()!.bounds;
const global = (app: App, win: string, id: string) => {
  const o = bounds(app, win).origin,
    l = app.layout(id)!;
  return { x: o.x + l.x, y: o.y + l.y, w: l.width, h: l.height };
};

test("空组：一行字；箭头的提示写着当前组", async () => {
  const app = await mark();
  await app.hover("handle");
  await app.hover("review");
  await app.wait(500);
  await app.waitFor("text:审阅 · 当前组还没有批注");
  await app.press("review");
  await app.waitFor("review-empty");
  expect(app.shows("tip")).toBe(false); // 下拉开着不出提示
  expect(app.accessibility("review")?.label).toBe("审阅当前组");
});

test("新的在上：编号、种类、话、目标与缩略图；不开面板", async () => {
  const app = await mark();
  await note(app, ["第一条", "第二条", "第三条"]);
  await openReview(app);
  expect(app.shows("library")).toBe(false);
  const ys = [3, 2, 1].map((n) => app.layout("review-row-" + n)!.y);
  expect(ys[0]!).toBeLessThan(ys[1]!);
  expect(ys[1]!).toBeLessThan(ys[2]!);
  const texts = app.texts();
  expect(texts).toContain("第三条");
  expect(texts).toContain("区域 120×85"); // 第二条是框的区域
  expect(texts.some((t) => /3 条，新的在上/.test(t))).toBe(true);
  expect(app.shows("review-thumb-2")).toBe(true); // 小范围有细节图就带缩略图（整块画布没有）
  // 下拉在展开的把手正下方，左端对齐
  const pill = global(app, "handle", "handle"),
    list = global(app, "review", "review-panel");
  expect(list.y).toBeGreaterThan(pill.y + pill.h);
  expect(list.y - (pill.y + pill.h)).toBeLessThan(12);
  expect(list.x).toBe(pill.x);
});

test("悬停一行出改字与删除：就地改话，删除点两次；点一行打开文件夹页并指到那条", async () => {
  const app = await mark();
  await note(app, ["第一条", "第二条", "第三条"]);
  await openReview(app);
  expect(app.shows("review-edit-2")).toBe(false); // 不悬停时不出按钮
  await app.hover("review-row-2");
  await app.waitFor("review-edit-2");
  expect(app.shows("review-thumb-2")).toBe(false); // 按钮让出缩略图的位置
  await app.press("review-edit-2");
  await app.waitFor("review-say-2");
  expect(app.shows("library")).toBe(false); // 按钮不算点这一行
  await app.clear("review-say-2");
  await app.type("review-say-2", "第二条改过");
  await app.submit("review-say-2");
  await app.waitFor("text:第二条改过");
  // 删除：第一次只问，第二次才删
  await app.hover("review-row-3");
  await app.press("review-delete-3");
  await app.waitFor("text:删除？");
  expect(app.shows("review-row-3")).toBe(true);
  await app.press("review-delete-3");
  await app.waitFor("review-row-3", { state: "gone" });
  expect(app.texts().some((t) => /2 条，新的在上/.test(t))).toBe(true);
  // 下拉随行数变矮，窗口跟着变
  expect(app.layout("review-list")!.height).toBe(2 * ROW);
  // 点一行：收起下拉，面板打开这一组并标出这一条
  await app.press("review-row-1");
  await app.waitFor("library");
  await app.waitFor("review-panel", { state: "gone" });
  await app.waitFor("item-1");
  expect(app.texts()).toContain("第二条改过");
  expect(app.shows("item-3")).toBe(false);
});

test("长组只露 6 行，可滚；底部打开文件夹页，滚到点进来的那条", async () => {
  const app = await mark();
  await note(app, ["1", "2", "3", "4", "5", "6", "7", "8"].map((s) => "第 " + s + " 句"));
  await openReview(app);
  expect(app.layout("review-list")!.height).toBe(6 * ROW);
  expect(app.layout("review-row-1")!.clipped).toBe(true); // 最旧的在下面，要滚才看得到
  await app.scroll("review-list", 2 * ROW);
  expect(app.layout("review-row-1")!.clipped).toBe(false);
  await app.press("review-folder");
  await app.waitFor("library");
  await app.waitFor("item-1");
  await app.press("back");
  await app.waitFor("project-" + app.texts().find((t) => t.startsWith("批注 "))!);
  // 从下拉点最新的一条：文件夹页从旧到新排，第 8 条在下面，进来时已滚到它
  await app.keyboard.press("escape");
  await openReview(app);
  await app.press("review-row-8");
  await app.waitFor("item-8");
  await app.waitUntil(() => app.layout("item-8")?.clipped === false);
});

test("Esc 先退改字再收；点别处收；指针在把手与下拉之间来回不收", async () => {
  const app = await mark();
  await note(app, ["第一条", "第二条"]);
  await openReview(app);
  await app.hover("review-row-1");
  await app.press("review-edit-1");
  await app.waitFor("review-say-1");
  await app.keyboard.press("escape");
  await app.waitFor("review-say-1", { state: "gone" });
  expect(app.shows("review-panel")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("review-panel", { state: "gone" });
  // 在把手与下拉之间来回：不收
  await openReview(app);
  await app.hover("review-row-2");
  await app.wait(LINGER + 100);
  await app.hover("handle");
  await app.wait(LINGER + 100);
  await app.hover("review-row-1");
  await app.wait(LINGER + 100);
  expect(app.shows("review-panel")).toBe(true);
  expect(app.shows("undo")).toBe(true); // 把手也还展开着
  // 点别处：Mark 失焦即收（这里点开面板，焦点去了面板）
  expect(app.window("review").state()!.focused).toBe(true);
  await app.press("history");
  await app.waitFor("library");
  await app.waitFor("review-panel", { state: "gone" });
});

test("指针离开把手与下拉：过了 linger 一起收；正在改字时不收", async () => {
  // 一窗预览：假桌面上的字可以悬停，指针才有地方「离开」（无头的多窗模式里只有 Mark 自己的窗口）
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.showcase": "1" } });
  await app.waitFor("handle");
  await app.wait(300);
  await openReview(app);
  await app.hover("review-row-1");
  await app.press("review-edit-1");
  await app.waitFor("review-say-1");
  await app.hover("text:立即购买");
  await app.wait(LINGER + 200);
  expect(app.shows("review-say-1")).toBe(true); // 改着字，不收
  await app.submit("review-say-1");
  await app.hover("review-row-1");
  await app.hover("text:立即购买");
  await app.wait(LINGER / 2);
  expect(app.shows("review-panel")).toBe(true); // linger 之内还在
  await app.wait(LINGER);
  await app.waitFor("review-panel", { state: "gone" });
  expect(app.shows("undo")).toBe(false); // 把手一起收起
});

test("把手贴近屏幕底部：下拉放到把手上方，下沿贴着把手", async () => {
  const app = await mark();
  await note(app, ["第一条", "第二条"]);
  const pill = global(app, "handle", "handle");
  const visibleBottom = 1024; // 无头屏幕的可见区下沿（去掉程序坞）
  await app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: "handle", position: { x: 12, y: 20 } },
        { type: "move", position: { x: 12, y: 20 + (visibleBottom - 90 - pill.y) / 2 } },
        { type: "move", position: { x: 12, y: 20 + (visibleBottom - 90 - pill.y) } },
        { type: "up" },
      ],
    },
  ]);
  await app.wait(400);
  const moved = global(app, "handle", "handle");
  expect(moved.y).toBe(visibleBottom - 90);
  // 刚拖完落定：指针在把手上挪一下、停够 linger 才展开
  await app.hover("handle");
  await app.hover("pick");
  await openReview(app);
  const now = global(app, "handle", "handle"),
    list = global(app, "review", "review-panel");
  expect(list.y + list.h).toBeLessThan(now.y);
  expect(now.y - (list.y + list.h)).toBeLessThan(12);
});

test("审阅下拉右上角有关闭：点了收起", async () => {
  const app = await open("./Preview.tsx", { platform: "macos" });
  await app.waitFor("handle");
  await openReview(app);
  await app.press("review-close");
  await app.waitUntil(() => !app.shows("review-panel"));
});
