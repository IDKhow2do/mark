/**
 * [INPUT]: 依赖 nsh/test 与 prompt.ts 的 folderPrompt、placeOf、describe。
 * [OUTPUT]: 验证复制给 Agent 的提示词：只有外部批注时是一句话，先看全貌图、再看局部图；混有改 Mark 本身的批注时
 *           单独列出组件与「文件:行」，其余编号另起一句。验证位置说明：应用、窗口、方位、pt 与百分比。
 * [POS]: 提示词的单测，不开窗口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, test } from "nsh/test";
import type { Item } from "./os";
import { describe, folderPrompt, placeOf } from "./prompt";

const PATH = "/Users/mark/Mark/官网改版";
const display = { id: "d", frame: { x: 0, y: 0, w: 1440, h: 900 }, scale: 2 };
const frame = { x: 10, y: 10, w: 80, h: 30 };
const outside = (n: number): Item => ({ n, kind: "element", say: "", target: { display, chain: [{ role: "AXButton", label: "导出", frame }] }, shots: [], at: "" });
const self = (n: number, component: string, source?: string): Item => ({
  ...outside(n),
  intent: "change-software",
  target: { display, chain: [{ role: "Mark", component, source, frame }] },
});

test("只有外部批注：一句话指向 mark.md 与概览图，先 grep 再改，按编号回报", () => {
  const text = folderPrompt({ path: PATH, items: 2 }, [outside(1), outside(2)]);
  expect(text).toContain(`${PATH}/mark.md`);
  expect(text).toContain(`${PATH}/shots/`);
  expect(text.includes("Mark 本身")).toBe(false);
  expect(text).toBe(
    `读 \`${PATH}/mark.md\`，处理 2 条。先看 \`${PATH}/shots/overview-*.png\`，编号对应条目；条目注明细节图时再打开。` +
      "先按「可搜文字」和「标识」grep 定位代码。图与文字冲突时以图为准。改完按编号回报改了哪个文件，" +
      `再打开 \`mark://reshoot?project=${encodeURIComponent(PATH)}\`（macOS 用 open 命令）让 Mark 拍改后图 shots/NNN-after.png，看图确认改对了。`,
  );
});

test("位置说明：相对窗口的方位、pt 与百分比；没有窗口时相对屏幕；点只给坐标；整扇窗口说点下处", () => {
  const window = { title: "定价页", frame: { x: 100, y: 50, w: 1000, h: 500 } };
  const app = { name: "示例", pid: 1 };
  const area = { x: 720, y: 90, w: 360, h: 60 }; // 窗口内 (620, 40)，宽 62%–98%，高 8%–20%
  const t = { app, window, display, chain: [] };
  expect(placeOf({ kind: "area", target: t, area })).toBe("示例 的「定价页」窗口的右上部：窗口内 (620, 40) 360×60 pt，宽 62%–98%，高 8%–20%");
  // 几乎整个窗口
  expect(placeOf({ kind: "area", target: t, area: { x: 100, y: 50, w: 1000, h: 480 } })).toContain("窗口的几乎整个：");
  // 元素用它自己的范围；正中
  const button = { role: "AXButton", label: "购买", frame: { x: 560, y: 280, w: 80, h: 40 } };
  expect(placeOf({ kind: "element", target: { ...t, chain: [button] } })).toContain("窗口的正中：窗口内 (460, 230) 80×40 pt");
  // 点
  expect(placeOf({ kind: "point", target: t, area: { x: 150, y: 500, w: 1, h: 1 } })).toBe("示例 的「定价页」窗口的左下部：窗口内 (50, 450) pt，宽 5%，高 90%");
  // 没有窗口：相对屏幕
  expect(placeOf({ kind: "area", target: { display, chain: [] }, area: { x: 0, y: 0, w: 720, h: 90 } })).toBe("屏幕的左上部：屏幕上 (0, 0) 720×90 pt，宽 0%–50%，高 0%–10%");
  expect(placeOf({ kind: "image" })).toBeUndefined();
  // 选中整扇窗口：范围说明不了位置，改说点下处；输入框上方也写点在哪
  const whole = { role: "AXWindow", label: "定价页", frame: window.frame };
  const picked = { kind: "element" as const, target: { ...t, chain: [whole] }, point: { x: 180, y: 510 } };
  expect(placeOf(picked)).toBe("示例 的「定价页」窗口的左下部（选中的是整扇窗口，以点下处为准）：点在窗口内 (80, 460) pt，宽 8%，高 92%");
  expect(describe(picked)).toBe("整扇窗口 · 点在左下部");
});

test("混有改 Mark 本身的批注：单独列出组件与源码位置，其余另说", () => {
  const items = [outside(1), self(2, "Handle.Pill", "Handle.tsx:142"), outside(3), self(4, "Library.ItemRow")];
  const text = folderPrompt({ path: PATH, items: 4 }, items, "/Users/me/stem/mark-nsh");
  expect(text).toContain("2 条是对 Mark 本身的修改请求");
  expect(text).toContain("源码在 `/Users/me/stem/mark-nsh`");
  expect(text).toContain("- 第 2 条 · Handle.Pill · Handle.tsx:142");
  expect(text).toContain("- 第 4 条 · Library.ItemRow");
  expect(text).toContain("其余第 1、3 条是对其他应用界面的批注");
});
