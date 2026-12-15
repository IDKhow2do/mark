/**
 * [INPUT]: 依赖 system 的 os()（createProject / saveItem / projects），os.ts 的 Item、Rect，NSH Storage。
 * [OUTPUT]: 提供 Mark（0.3 版记录的形状）、toItem 与 importLegacy：把 0.3 版存在 NSH Storage 的草稿与最近复制（mark.capsules.v2，更早的 batch）
 *           一次性转成项目文件夹，返回导入的项目数。
 * [POS]: 旧数据的单向迁移。只读旧键、不删旧键，成功后写 mark.imported 标记，之后不再运行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { Storage } from "nsh";
import type { Item, Rect } from "./os";
import { os } from "./system";

// ---- 0.3 版存在 Storage 里的记录形状（只读） ----
type Legacy = {
  app?: string;
  bundleID?: string;
  pid?: number;
  windowTitle?: string;
  windowID?: number;
  role?: string;
  controlName?: string;
  identifier?: string;
  display?: Rect;
};
export type Mark = {
  n: number;
  kind: "元素" | "点" | "区域" | "文字" | "窗口";
  where: string;
  say: string;
  detail: string;
  quote?: string;
  rect?: Rect;
  window?: Rect;
  target?: Legacy;
};

const DONE = "mark.imported";
const SOURCES = ["mark.capsules.v2", "batch"];
type Batch = { id?: string; items: Mark[]; name?: string; copiedAt?: number };
const KIND: Record<Mark["kind"], Item["kind"]> = { 元素: "element", 窗口: "element", 区域: "area", 点: "point", 文字: "text" };
const ZERO = { x: 0, y: 0, w: 0, h: 0 };

// 旧记录 → 新批注。旧截图在系统缓存里且会过期，不搬；坐标、控件与原文都保留
export function toItem(m: Mark, at: string): Omit<Item, "n"> {
  const t = m.target ?? {};
  const kind = KIND[m.kind] ?? "point";
  const chain =
    kind === "element" && m.rect
      ? [{ role: t.role ?? (m.kind === "窗口" ? "AXWindow" : "AXUnknown"), label: t.controlName ?? t.windowTitle, identifier: t.identifier, frame: m.rect }]
      : [];
  return {
    kind,
    say: m.say ?? "",
    text: m.quote,
    target: {
      app: t.app ? { name: t.app, pid: t.pid ?? 0, bundle: t.bundleID } : undefined,
      window: m.window ? { title: t.windowTitle, frame: m.window } : undefined,
      display: { id: "", frame: t.display ?? ZERO, scale: 1 },
      chain,
    },
    area: kind === "element" ? undefined : m.rect,
    shots: [],
    at,
  };
}

const title = (b: Batch) =>
  (b.name || b.items[0]?.say || b.items[0]?.quote || b.items[0]?.where || "导入的批注").replace(/\s+/g, " ").slice(0, 24);

async function legacyBatches(): Promise<Batch[]> {
  for (const key of SOURCES) {
    const raw = await Storage.getItem(key);
    if (!raw) continue;
    const parsed = JSON.parse(raw) as Batch[] | Mark[];
    // 最早的 batch 键直接存一批 Mark
    return key === "batch" ? [{ items: parsed as Mark[] }] : (parsed as Batch[]);
  }
  return [];
}

export async function importLegacy(): Promise<number> {
  if (await Storage.getItem(DONE)) return 0;
  const batches = (await legacyBatches()).filter((b) => Array.isArray(b.items) && b.items.length);
  const taken = new Set(os().projects().map((p) => p.name));
  for (const b of batches) {
    let name = title(b);
    for (let i = 2; taken.has(name); i++) name = `${title(b)} ${i}`;
    taken.add(name);
    const project = os().createProject(name);
    const at = new Date(b.copiedAt ?? Date.now()).toISOString();
    for (const m of b.items) os().saveItem(project.path, toItem(m, at));
  }
  await Storage.setItem(DONE, new Date().toISOString());
  return batches.length;
}
