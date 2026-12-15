/**
 * [INPUT]: 依赖 nsh/test 与 textsel.ts 的纯函数。
 * [OUTPUT]: 验证「框文字」的选字：行内从某字到某字、跨行按阅读顺序、反着拖、落在行外取最近的行、没有分界时均分。
 * [POS]: 选字规则的单测，不开窗口。真机上的拖动在 proof/run.mjs。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, test } from "nsh/test";
import { caretAt, readingOrder, selectText } from "./textsel";

// 两行，每个字 10pt 宽
const line = (text: string, x: number, y: number) => ({
  text,
  frame: { x, y, w: text.length * 10, h: 20 },
  cuts: Array.from({ length: text.length + 1 }, (_, i) => x + i * 10),
});
const one = line("第一行ALPHA甲乙", 100, 100);
const two = line("第二行BETA戊己", 100, 130);
const lines = readingOrder([two, one]);

test("阅读顺序：先上后下，同一排从左到右", () => {
  expect(lines.map((l) => l.text)).toEqual(["第一行ALPHA甲乙", "第二行BETA戊己"]);
  const right = line("右栏", 400, 102);
  expect(readingOrder([right, two, one]).map((l) => l.text)).toEqual(["第一行ALPHA甲乙", "右栏", "第二行BETA戊己"]);
});

test("行内：从某个字拖到某个字，只取中间的字，高亮一段", () => {
  // 落在字的左半边是这个字之前
  const s = selectText(lines, { x: 132, y: 110 }, { x: 178, y: 110 });
  expect(s.text).toBe("ALPHA");
  expect(s.fragments).toEqual([{ x: 130, y: 100, w: 50, h: 20 }]);
});

test("跨行：从一行中间到下一行中间，每行一段高亮，反着拖也一样", () => {
  const s = selectText(lines, { x: 181, y: 108 }, { x: 141, y: 136 });
  expect(s.text).toBe("甲乙\n第二行B");
  expect(s.fragments).toEqual([
    { x: 180, y: 100, w: 20, h: 20 },
    { x: 100, y: 130, w: 40, h: 20 },
  ]);
  expect(selectText(lines, { x: 141, y: 136 }, { x: 181, y: 108 })).toEqual(s);
});

test("落在行外：取竖直方向最近的行；横向超出取行首或行尾", () => {
  expect(caretAt(lines, { x: 50, y: 90 })).toEqual({ line: 0, index: 0 });
  expect(caretAt(lines, { x: 400, y: 160 })).toEqual({ line: 1, index: 9 });
  expect(selectText(lines, { x: 50, y: 90 }, { x: 400, y: 160 }).text).toBe("第一行ALPHA甲乙\n第二行BETA戊己");
  expect(selectText([], { x: 0, y: 0 }, { x: 10, y: 10 })).toEqual({ text: "", fragments: [] });
});

test("系统层没给分界：按行宽均分", () => {
  const plain = [{ text: "abcd", frame: { x: 0, y: 0, w: 40, h: 20 } }];
  expect(selectText(plain, { x: 9, y: 5 }, { x: 31, y: 5 }).text).toBe("bc");
});
