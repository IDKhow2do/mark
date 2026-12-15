/**
 * [INPUT]: 依赖 sources.json（sources.mjs 生成的「组件 → 文件:行」）、system 的 os().sourceDir() 与 ownPid()、
 *           dock 的屏幕列表、geometry 的 contains / screenAt，NSH 的 context、cleanup 与 ViewRef.measure。
 * [OUTPUT]: 提供 Origin（窗口左上角的全局位置，窗口根部提供）、part（给一个部件登记名字，返回 ref）、
 *           selfAt（指针下 Mark 自己的部件链，组成 Target）、PartName。
 * [POS]: Mark 自己的组件树。系统层的 hitTest 跳过 Mark 的窗口，Mark 的界面由这里解析：
 *        拾取时先问 selfAt，指针不在 Mark 的部件上才交给系统层。开发版另带源码位置，供改 Mark 本身。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { cleanup, context, type ViewRef } from "nsh";
import { screens } from "./dock";
import { contains, screenAt } from "./geometry";
import type { Element, Point, Rect, Target } from "./os";
import sources from "./sources.json";
import { os } from "./system";

export type PartName = keyof typeof sources;
// 每扇窗口左上角的全局位置。窗口根部用 Origin.Provider 给出；一窗预览里全是 0
export const Origin = context<() => Point>(() => ({ x: 0, y: 0 }));

type Part = { name: PartName; label: string; origin: () => Point; node?: ViewRef };
const parts = new Set<Part>();

// 在组件函数体里调用：登记这个部件，卸载时注销。返回给 View 的 ref。名字与 sources.json 对应，
// sources.mjs 按 part("名字", …) 的调用行生成源码位置，所以名字要写成字面量
export function part(name: PartName, label: string): (node: ViewRef) => void {
  const entry: Part = { name, label, origin: Origin() };
  parts.add(entry);
  cleanup(() => parts.delete(entry));
  return (node) => (entry.node = node);
}

// 源码目录只问一次：开发版有，发行版为 null（不写源码位置）
let dir: string | null | undefined;
const sourceDir = () => (dir === undefined ? (dir = os().sourceDir()) : dir);

async function frameOf(x: Part): Promise<Rect | null> {
  const m = await x.node?.measure();
  if (!m) return null;
  const o = x.origin();
  return { x: o.x + m.pagePosition.x, y: o.y + m.pagePosition.y, w: m.bounds.size.width, h: m.bounds.size.height };
}

// 指针下 Mark 自己的部件，由小到大排成链（chain[0] 最深）。不在任何部件上时为 null
export async function selfAt(p: Point): Promise<Target | null> {
  const list = [...parts];
  const frames = await Promise.all(list.map(frameOf));
  const hit = list
    .map((x, i) => ({ x, frame: frames[i] }))
    .filter((h): h is { x: Part; frame: Rect } => !!h.frame && contains(h.frame, p))
    .sort((a, b) => a.frame.w * a.frame.h - b.frame.w * b.frame.h);
  if (!hit.length) return null;
  const dev = !!sourceDir();
  const chain: Element[] = hit.map(({ x, frame }) => ({
    role: "Mark",
    label: x.label,
    frame,
    component: x.name,
    ...(dev ? { source: sources[x.name] } : {}),
  }));
  const s = screenAt(screens(), p);
  return {
    app: { name: "Mark", pid: os().ownPid(), bundle: "dev.stem.mark" },
    window: { title: "Mark", frame: chain[chain.length - 1]!.frame },
    display: { id: s.id, frame: s.frame, scale: s.scale },
    chain,
  };
}
