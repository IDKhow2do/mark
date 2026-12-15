/**
 * [INPUT]: 依赖 system 的 os()（根目录、搬组、云盘位置）与 osAsync()（系统的选文件夹窗口），projects 的 attempt / refresh / rootMoved / loadCurrent，
 *           ui 的 notify，NSH signal。
 * [OUTPUT]: 提供 rootPath（现在的根目录，跟着项目列表重读）、rootAsk（换根目录途中要问的一句：放在云盘里的提醒，或原来的组搬不搬）、choosingFolder（选文件夹窗口开着）、
 *           changeRoot（开选文件夹窗口）、useAnyway（云盘里也照用）、switchRoot（搬过去 / 只换位置）、cancelRoot、tilde（主目录缩成 ~）。
 * [POS]: 批注文件夹（根目录）可以改。项目面板的「项目」下点路径或「更改…」进来：选文件夹 → 在云盘里先提醒（可仍然使用）→
 *        原来有组时问一次搬不搬 → setRoot 写进设置（之后启动时的旧根目录搬家不再动它）→ 搬组（与搬家同一套：改名或复制核对后删旧）→
 *        记着的当前组跟着换路径（rootMoved），只换位置时当前组改成新根目录里最近的一组。问的话画在 Library 的根目录那一行下面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { signal } from "nsh";
import { attempt, loadCurrent, projects, refresh, rootMoved } from "./projects";
import { os, osAsync } from "./system";
import { notify } from "./ui";

// 云盘提醒：选的文件夹会被同步（place 是哪儿）；搬不搬：原来的根目录下有 count 组
export type RootAsk = { kind: "cloud"; path: string; place: string } | { kind: "move"; from: string; to: string; count: number };
export const rootAsk = signal<RootAsk | null>(null);
// 选文件夹窗口开着时项目面板会失焦：这时不收面板，选完回来接着问
export const choosingFolder = signal(false);

// 现在的根目录：跟着 refresh（项目列表重读）一起重读，换过之后界面上的路径跟着变
export const rootPath = () => (projects(), os().root());

// 主目录缩成 ~（macOS /Users/名字，Windows C:\Users\名字）
export const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, "~").replace(/^[A-Z]:\\Users\\[^\\]+/i, "~");
const trim = (path: string) => (path.length > 1 ? path.replace(/[\\/]+$/, "") : path);

// 点「更改…」：从当前根目录开始选
export async function changeRoot() {
  if (choosingFolder()) return;
  rootAsk.set(null);
  choosingFolder.set(true);
  const picked = await osAsync()
    .chooseFolder(os().root())
    .catch((e: unknown) => {
      notify("没能打开选文件夹的窗口" + (e instanceof Error && e.message ? " · " + e.message : ""));
      return null;
    })
    .finally(() => choosingFolder.set(false));
  if (!picked) return;
  const path = trim(picked);
  if (path === trim(os().root())) return;
  const place = os().cloudPlace(path);
  if (place) return rootAsk.set({ kind: "cloud", path, place });
  askMove(path);
}

// 云盘里也照用
export function useAnyway() {
  const ask = rootAsk();
  if (ask?.kind === "cloud") askMove(ask.path);
}

export const cancelRoot = () => rootAsk.set(null);

// 原来的根目录下有组就问一次搬不搬；没有就直接换
function askMove(to: string) {
  const from = os().root();
  const count = attempt(() => os().projects().length, "读不到原来的批注文件夹") ?? 0;
  if (count) rootAsk.set({ kind: "move", from, to, count });
  else void switchRoot(to, false);
}

// 换根目录：先写设置（失败就什么都没变），再按选择搬组。搬过去时记着的当前组跟着换路径；只换位置时改成新根目录里最近的一组
export async function switchRoot(to: string, move: boolean) {
  rootAsk.set(null);
  const from = os().root();
  if (attempt(() => (os().setRoot(to), true), "没能换批注文件夹") === undefined) return;
  const moved = move ? attempt(() => os().moveProjects(from, to), "没能把原来的组搬过去") : undefined;
  if (moved?.moved.length) await rootMoved(from, to);
  refresh();
  await loadCurrent();
  const where = tilde(to);
  if (!move) return notify(`批注文件夹换到 ${where}，原来的组留在原处`);
  if (!moved) return;
  const left = moved.left.length ? `，${moved.left.length} 组留在原处（${moved.left.map((l) => `${l.name}：${l.why}`).join("；")}）` : "";
  notify(`批注文件夹换到 ${where}，搬过去 ${moved.moved.length} 组${left}`);
}
