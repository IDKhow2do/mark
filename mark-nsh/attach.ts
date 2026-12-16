/**
 * [INPUT]: 不依赖别的模块（纯函数）。
 * [OUTPUT]: 提供 isPasted / imageNo / pastedOf（粘贴图与它的编号）、nextImageName（下一张粘贴图的文件名）、
 *           tokenOf / IMAGE_TOKEN（说明里指一张图的写法「[图片 #k]」）、dropToken（去掉某张图的指代）、
 *           keepAtomic（输入框里改字时把「[图片 #k]」当一整块：删到它就整块删掉，往它中间打字挪到它后面）、
 *           picturesOf / sceneOf / pictureName（一条的图：认得出是哪一处的在前；看图的标题）。
 * [POS]: 粘贴图片的编号与说明里的指代，以及一条批注有哪些图可看。界面（Attachments、Composer、Library、Review）与 projects 共用。
 *        编号取自文件名，不重排：NNN-paste.png 是 #1，NNN-paste-k.png 是 #k。去掉一张后别的编号不变，
 *        它的指代从说明里一起去掉；之后再粘贴，取最小的空号。
 *        NSH 的 Input 只有纯文字，做不出原子的小块：指代在框里就是「[图片 #k]」这几个字，删与打字的原子性在这里补。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

const PASTED = /-paste(?:-(\d+))?\.png$/;
export const isPasted = (shot: string) => PASTED.test(shot);
export function imageNo(shot: string): number {
  const m = PASTED.exec(shot);
  return m ? (m[1] ? Number(m[1]) : 1) : 0;
}
export type Pasted = { shot: string; k: number };
export const pastedOf = (shots: readonly string[]): Pasted[] =>
  shots.filter(isPasted).map((shot) => ({ shot, k: imageNo(shot) })).sort((a, b) => a.k - b.k);

// 一条批注的图，认得出是哪一处的在前：细节图、全貌图、概览图（框和编号画在那扇窗口上），再是粘贴的图。路径相对项目文件夹
const CROP = /-crop\.png$/;
const CONTEXT = /-context\.png$/;
const OVERVIEW = /(^|\/)overview-\d+\.png$/;
type Pictured = { shots: readonly string[]; overview?: { k: number } };
export const sceneOf = (i: Pictured): string[] => [
  ...i.shots.filter((s) => CROP.test(s)),
  ...i.shots.filter((s) => CONTEXT.test(s)),
  ...(i.overview ? [`shots/overview-${i.overview.k}.png`] : []),
];
export const picturesOf = (i: Pictured): string[] => [...sceneOf(i), ...pastedOf(i.shots).map((x) => x.shot)];
export function pictureName(shot: string) {
  if (isPasted(shot)) return "#" + imageNo(shot);
  if (CONTEXT.test(shot)) return "全貌图";
  if (OVERVIEW.test(shot)) return "概览图";
  return "细节图";
}

/** 第 n 条的下一张粘贴图：取最小的空号。taken 为这条已有的与正等着删的图。 */
export function nextImageName(n: number, taken: ReadonlySet<string>) {
  const pad = String(n).padStart(3, "0");
  for (let k = 1; ; k++) {
    const name = `shots/${pad}-paste${k === 1 ? "" : "-" + k}.png`;
    if (!taken.has(name)) return name;
  }
}

export const tokenOf = (k: number) => `[图片 #${k}]`;
export const IMAGE_TOKEN = /\[图片 #(\d+)\]/g;

// 一段话里每个指代的范围（UTF-16 下标，[start, end)）
function tokens(text: string) {
  return [...text.matchAll(IMAGE_TOKEN)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, k: Number(m[1]) }));
}

/** 去掉第 k 张图的指代；它两边的空格只留一个，在开头或末尾时不留。 */
export function dropToken(text: string, k: number) {
  return text.replace(new RegExp(`( ?)\\[图片 #${k}\\]( ?)`, "g"), (m: string, before: string, after: string, at: number, all: string) =>
    at === 0 || at + m.length === all.length ? "" : before || after,
  );
}

/**
 * 输入框从 prev 改成了 next：删到一个指代的一部分就整块删掉；往指代中间打字（或粘贴）挪到它后面。
 * 返回改好的字与光标该在的位置（与 next 一样时 caret 为 undefined，不用动光标）。
 */
export function keepAtomic(prev: string, next: string): { value: string; caret?: number } {
  if (prev === next) return { value: next };
  // 改动的范围：前后相同的部分之外
  let p = 0;
  const max = Math.min(prev.length, next.length);
  while (p < max && prev[p] === next[p]) p++;
  let s = 0;
  while (s < max - p && prev[prev.length - 1 - s] === next[next.length - 1 - s]) s++;
  let from = p,
    to = prev.length - s; // prev 里被换掉的 [from, to)
  const inserted = next.slice(p, next.length - s);
  let moved = false;
  for (const t of tokens(prev)) {
    const touched = to > from ? from < t.end && to > t.start : from > t.start && from < t.end;
    if (!touched) continue;
    if (to > from) {
      // 删（或替换）碰到了这块：整块一起删
      from = Math.min(from, t.start);
      to = Math.max(to, t.end);
    } else {
      // 只是在块中间插入：挪到块后面
      from = to = t.end;
      moved = true;
    }
  }
  const value = prev.slice(0, from) + inserted + prev.slice(to);
  if (value === next && !moved) return { value };
  return { value, caret: from + inserted.length };
}
