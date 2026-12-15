/**
 * [INPUT]: 依赖 os.ts 的 Point、Rect、TextLine 类型。不依赖 NSH，可在任何引擎里单测。
 * [OUTPUT]: 提供 Caret（第几行第几个字的分界）、readingOrder（按阅读顺序排行）、caretAt（指针落在哪个分界）、
 *           selectText（从一个点拖到另一个点：选中的字与每行一段的高亮）。
 * [POS]: 「框文字」的选字规则。pick.ts 拿系统层给的屏上文字排布（每行带逐字分界），拖动时按它算高亮与选中的字，
 *        像在原生文本里选字一样：从起点那个字到终点那个字，按阅读顺序，跨行时中间整行都选上。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import type { Point, Rect, TextLine } from "./os";

export type Caret = { line: number; index: number };
export type Selection = { text: string; fragments: Rect[] };

// 一行逐字的分界：系统层给的 cuts；没有时按行宽均分
const cutsOf = (l: TextLine): number[] =>
  l.cuts && l.cuts.length === l.text.length + 1
    ? l.cuts
    : Array.from({ length: l.text.length + 1 }, (_, i) => l.frame.x + (l.frame.w * i) / Math.max(1, l.text.length));

// 阅读顺序：先按行（竖直方向重叠过半算同一排），同一排从左到右
export function readingOrder(lines: TextLine[]): TextLine[] {
  const mid = (l: TextLine) => l.frame.y + l.frame.h / 2;
  const sameRow = (a: TextLine, b: TextLine) => Math.abs(mid(a) - mid(b)) < Math.min(a.frame.h, b.frame.h) / 2;
  return [...lines].sort((a, b) => (sameRow(a, b) ? a.frame.x - b.frame.x : mid(a) - mid(b)));
}

// 指针落在哪一行、哪个字的分界：先找竖直方向最近的行（在行里为 0），同样近取横向更近的；
// 行内取最近的分界（落在字的左半边是这个字之前，右半边是之后）
export function caretAt(lines: TextLine[], p: Point): Caret | null {
  if (!lines.length) return null;
  const dy = (l: TextLine) => Math.max(0, l.frame.y - p.y, p.y - (l.frame.y + l.frame.h));
  const dx = (l: TextLine) => Math.max(0, l.frame.x - p.x, p.x - (l.frame.x + l.frame.w));
  let best = 0;
  lines.forEach((l, i) => {
    const b = lines[best]!;
    if (dy(l) < dy(b) || (dy(l) === dy(b) && dx(l) < dx(b))) best = i;
  });
  const cuts = cutsOf(lines[best]!);
  let index = 0;
  cuts.forEach((x, i) => {
    if (Math.abs(x - p.x) < Math.abs(cuts[index]! - p.x)) index = i;
  });
  return { line: best, index };
}

const before = (a: Caret, b: Caret) => a.line < b.line || (a.line === b.line && a.index <= b.index);

// 从 a 拖到 b：两点各落到一个分界，按阅读顺序取中间的字。每行一段高亮（起点行从起点到行尾，中间整行，终点行从行首到终点）。
// lines 须已按 readingOrder 排好。没选中任何字时 text 为空
export function selectText(lines: TextLine[], a: Point, b: Point): Selection {
  const ca = caretAt(lines, a),
    cb = caretAt(lines, b);
  if (!ca || !cb) return { text: "", fragments: [] };
  const [from, to] = before(ca, cb) ? [ca, cb] : [cb, ca];
  const parts: string[] = [];
  const fragments: Rect[] = [];
  for (let i = from.line; i <= to.line; i++) {
    const l = lines[i]!;
    const cuts = cutsOf(l);
    const start = i === from.line ? from.index : 0;
    const end = i === to.line ? to.index : l.text.length;
    if (end <= start) continue;
    parts.push(l.text.slice(start, end));
    fragments.push({ x: cuts[start]!, y: l.frame.y, w: cuts[end]! - cuts[start]!, h: l.frame.h });
  }
  return { text: parts.join("\n").trim(), fragments };
}
