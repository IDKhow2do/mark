/**
 * [INPUT]: 依赖 nsh/test、attach 的编号与指代规则。
 * [OUTPUT]: 验证粘贴图的编号取自文件名（不重排）、下一张取最小的空号（等着删的不算空）、去掉指代时空格只留一个，
 *           一条的图认得出是哪一处的在前（细节、全貌、概览，再是粘贴的），以及「[图片 #k]」在输入框里是一整块：退格删到它整块删、删一段碰到它连它一起删、往它中间打字挪到它后面、别处照常。
 * [POS]: 粘贴图片指代的单测。界面上的粘贴、去掉、撤销与看大图在 attachments.test.tsx。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, test } from "nsh/test";
import { dropToken, imageNo, keepAtomic, nextImageName, pastedOf, pictureName, picturesOf, tokenOf } from "./attach";

test("编号取自文件名，去掉一张别的不变；下一张取最小的空号", () => {
  expect(imageNo("shots/001-paste.png")).toBe(1);
  expect(imageNo("shots/001-paste-3.png")).toBe(3);
  expect(imageNo("shots/001-crop.png")).toBe(0);
  expect(pastedOf(["shots/001-paste-3.png", "shots/001-crop.png", "shots/001-paste.png"])).toEqual([
    { shot: "shots/001-paste.png", k: 1 },
    { shot: "shots/001-paste-3.png", k: 3 },
  ]);
  expect(nextImageName(1, new Set(["shots/001-paste.png", "shots/001-paste-3.png"]))).toBe("shots/001-paste-2.png");
  expect(nextImageName(12, new Set())).toBe("shots/012-paste.png");
});

test("去掉某张图的指代：两边的空格只留一个，别的图不动", () => {
  expect(dropToken("按钮[图片 #1]改成[图片 #2]那样", 1)).toBe("按钮改成[图片 #2]那样");
  expect(dropToken("look at [图片 #2] here", 2)).toBe("look at here");
  expect(dropToken("a [图片 #2]b", 2)).toBe("a b");
  expect(dropToken("[图片 #12] 和 [图片 #1]", 1)).toBe("[图片 #12] 和");
});

test("指代是一整块：退格、删一段、往中间打字", () => {
  const t = "改成" + tokenOf(2) + "那样";
  // 在块末尾退格：整块删掉，光标停在原处
  expect(keepAtomic(t, "改成[图片 #2那样")).toEqual({ value: "改成那样", caret: 2 });
  // 删一段，跨进块里：连块一起删
  expect(keepAtomic(t, "改片 #2]那样")).toEqual({ value: "改那样", caret: 1 });
  // 往块中间打字：挪到块后面
  expect(keepAtomic(t, "改成[图片 x#2]那样")).toEqual({ value: "改成[图片 #2]x那样", caret: 10 });
  // 别处打字、删字照常
  expect(keepAtomic(t, t + "。")).toEqual({ value: t + "。" });
  expect(keepAtomic(t, "成" + tokenOf(2) + "那样")).toEqual({ value: "成" + tokenOf(2) + "那样" });
  // 整块选中删掉也照常
  expect(keepAtomic(t, "改成那样")).toEqual({ value: "改成那样" });
});

test("一条的图：细节图、全貌图、概览图在前，粘贴的图按编号在后；看图标题写是哪种", () => {
  const shots = ["shots/004-paste-2.png", "shots/004-context.png", "shots/004-paste.png", "shots/004-crop.png"];
  const all = picturesOf({ shots, overview: { k: 2 } });
  expect(all).toEqual(["shots/004-crop.png", "shots/004-context.png", "shots/overview-2.png", "shots/004-paste.png", "shots/004-paste-2.png"]);
  expect(all.map(pictureName)).toEqual(["细节图", "全貌图", "概览图", "#1", "#2"]);
  expect(picturesOf({ shots: [] })).toEqual([]);
});
