/**
 * [INPUT]: 依赖 pick 的 picking / draft / say / box / down / up（选中与输入框）、prefs 的 prefs（用哪个键、听写语言）与 talkLabel / langsOf、system 的 os()（读键、读听到的字）
 *           与 osAsync()（开始与停止听写）、design 的 M.talkHold，NSH signal。
 * [OUTPUT]: 提供 talk（正在听：响度的最近几格；或没听成的一句话）、talkKey（按键现在的名字）、joinSpoken（把听到的接在已写的话后面）、
 *           watchTalk / unwatchTalk（拾取开始与结束时开关读键）、tickTalk（读一次键，计时器每 40ms 调它）与 useTalkClock（换时钟，测试用）。
 * [POS]: 按住说话。只在拾取中读键：设置里选的键（默认 ⌃，Windows Ctrl；macOS 可换 fn）单独按住 M.talkHold 才开始听，松开即停，听到的字接进输入框，回车照常记下。
 *        还没有输入框时，先像单击一样选中指针下的高亮（或点），再听。识别只在本机（系统层保证），声音不出这台电脑。
 *        按住时又按了别的键（⌃A 之类）就作废这段，输入框恢复原样。Esc 退出拾取、换一条草稿也一样作废。
 *        听写语言按设置排在前面，本机识别不了再试另一个。
 *        默认 ⌃ 的理由：⌥ 已是记位置、⇧ 是多选、⌘ 是拖动挪到与 ⌘V / ⌘Z，Fn（🌐）是系统听写与表情；⌃ 单独按住在 macOS 文字输入与
 *        Mark 里都没有含义（⌃ 单击是右键，但这里只认按住不点）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { signal } from "nsh";
import { M } from "./design";
import { box, down, draft, picking, say, up } from "./pick";
import { langsOf, prefs, talkLabel } from "./prefs";
import { os, osAsync } from "./system";

// 按键现在的名字（设置里可换）
export const talkKey = () => talkLabel(prefs().talk);
// poll：读键与读字的间隔（不是视觉值）；bars：波形格数
const TALK = { poll: 40, bars: 5 };

// listening：正在听，levels 为最近几格响度（0–1，新的在后）；error：没听成，写在输入框上方
export type Talk = { listening: true; levels: number[] } | { listening: false; error: string };
export const talk = signal<Talk | null>(null);

// 听到的字接在已写的话后面：中文直接接，其余隔一个空格
const CJK = /[　-鿿＀-￯]$/;
export function joinSpoken(base: string, heard: string) {
  const b = base.replace(/\s+$/, ""),
    h = heard.trim();
  if (!h) return base;
  if (!b) return h;
  return b + (CJK.test(b) ? "" : " ") + h;
}

// 时钟：按住多久按它算。测试换成手拨的钟并自己调 tickTalk，慢机器上计时器晚到也不影响结果
let clock = () => Date.now();
export const useTalkClock = (now: () => number) => (clock = now);

let timer: ReturnType<typeof setInterval> | null = null;
let since: number | null = null; // 按住说话的键单独按着从何时起（界面自己计时：Windows 不给按了多久）
let session: { base: string; draft: unknown; ready: Promise<boolean> } | null = null;

export function watchTalk() {
  if (timer) return;
  since = null;
  timer = setInterval(tickTalk, TALK.poll);
}
export function unwatchTalk() {
  if (timer) clearInterval(timer);
  timer = null;
  since = null;
  cancel();
  talk.set(null);
}

export function tickTalk() {
  if (!picking()) return unwatchTalk();
  // 没听成的那句话跟着那条草稿走：草稿没了就收起
  if (!session && talk() && !draft()) talk.set(null);
  const key = os().pushKey(prefs().talk);
  if (session) {
    // 换了草稿（Esc、记下、换一条）或按成了组合键：作废这段
    if ((session.draft !== null && draft() !== session.draft) || (key.held && !key.alone)) return cancel(true);
    if (!key.held) return void finish();
    return listenTick();
  }
  if (!key.held || !key.alone) {
    since = null;
    return;
  }
  since ??= clock();
  if (clock() - since >= M.talkHold && !box()) void begin();
}

// 开始：没有输入框就先选中指针下的东西（与单击同一条路），再开麦克风
async function begin() {
  since = Number.POSITIVE_INFINITY; // 这次按住只开始一次
  if (!draft()) {
    const p = os().pointer();
    down(p);
    await up(p);
    if (!draft() || !picking()) return;
  }
  const base = say();
  const at = draft();
  talk.set(null);
  talk.set({ listening: true, levels: Array(TALK.bars).fill(0) });
  const ready = osAsync()
    .listen(langsOf(prefs().lang))
    .then(
      () => true,
      (e: unknown) => {
        if (session?.ready === ready) session = null;
        talk.set({ listening: false, error: e instanceof Error && e.message ? e.message : "没能开始听" });
        return false;
      },
    );
  session = { base, draft: at, ready };
}

function listenTick() {
  const heard = os().heard();
  const now = talk();
  if (!session || !now?.listening) return;
  talk.set({ listening: true, levels: [...now.levels.slice(1), heard.level] });
  if (heard.text) say.set(joinSpoken(session.base, heard.text));
}

// 松开：等最终的字，接进输入框
async function finish() {
  const s = session!;
  session = null;
  since = null;
  if (!(await s.ready)) return;
  const heard = await osAsync()
    .stopListening()
    .catch(() => null);
  if (draft() !== s.draft) return;
  if (heard?.error && !heard.text) return talk.set({ listening: false, error: "没听清，再说一次" });
  talk.set(null);
  say.set(joinSpoken(s.base, heard?.text ?? ""));
}

// 作废：关麦克风不要结果；restore 时输入框回到开始听之前
function cancel(restore = false) {
  const s = session;
  session = null;
  if (!s) return;
  since = Number.POSITIVE_INFINITY;
  void s.ready.then((ok) => (ok ? osAsync().stopListening().catch(() => null) : null));
  if (talk()?.listening) talk.set(null);
  if (restore && draft() === s.draft) say.set(s.base);
}
