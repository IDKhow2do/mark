/**
 * [INPUT]: 依赖 nsh/test，ink 的 parseHex、hexOf、hsvOf，snip 的 remembered。
 * [OUTPUT]: 验证自选颜色的算术：十六进制的读法（# 可省、三位展开、大小写、坏值）、HSV 与 #rrggbb 往返不走样、最近用过的排法（新的在前、不重复、有上限）。
 * [POS]: 取色器的单测，不开窗口。界面与导出在 snip.test.tsx。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, test } from "nsh/test";
import { INK } from "./design";
import { hexOf, hsvOf, parseHex } from "./ink";
import { remembered } from "./snip";

test("十六进制：# 可省，三位展开，统一小写；别的都不认", () => {
  expect(parseHex("#3A7BD5")).toBe("#3a7bd5");
  expect(parseHex("3a7bd5")).toBe("#3a7bd5");
  expect(parseHex(" #abc ")).toBe("#aabbcc");
  for (const bad of ["", "#", "zz", "#12345", "#1234567", "rgb(1,2,3)"]) expect(parseHex(bad)).toBe(null);
});

test("HSV 与 #rrggbb 往返不走样", () => {
  for (const hex of ["#000000", "#ffffff", "#ff0000", "#00ff00", "#0000ff", "#3a7bd5", "#c0392b", "#808080", "#f1c40f"]) expect(hexOf(hsvOf(hex))).toBe(hex);
  expect(hexOf({ h: 120, s: 1, v: 1 })).toBe("#00ff00");
  expect(hsvOf("#ffffff")).toEqual({ h: 0, s: 0, v: 1 });
});

test("最近用过：新的在前，不重复，至多 INK.recent 个", () => {
  expect(remembered(["#a", "#b"], "#b")).toEqual(["#b", "#a"]);
  let list: string[] = [];
  for (let i = 0; i < INK.recent + 3; i++) list = remembered(list, "#" + i);
  expect(list.length).toBe(INK.recent);
  expect(list[0]).toBe("#" + (INK.recent + 2));
});
