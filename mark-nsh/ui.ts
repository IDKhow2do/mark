/**
 * [INPUT]: 依赖 NSH signal 与 Storage（只存「换粒度」的提示看没看过）、design 的提示停留时长。
 * [OUTPUT]: 提供 toast / notify（一句短提示）、library（项目面板开关、正在看的文件夹与要指给人看的那条）和 openLibrary / closeLibrary，
 *           review / reviewEdit（审阅下拉开关、正在改的那条）与 openReview / closeReview，
 *           stepTip / loadStepTip / stepTipSeen（第一次换粒度前元素名小签上的「↑ 选大一圈 · ↓ 选小一圈」，换过一次就不再出现），
 *           以及两个固定的应用内快捷键 UNDO（撤销）与 PREFS（设置）。开始标注的快捷键可改，在 prefs.ts。
 * [POS]: 几个窗口共用的界面状态。不碰系统层，不做业务判断。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { signal, Storage } from "nsh";
import { M } from "./design";

// 固定的应用内快捷键：把手的提示、面板的设置行、设置窗口与装配点共用一份
export const UNDO = "mod+z"; // ⌘Z / Ctrl+Z
export const PREFS = "mod+,"; // ⌘, / Ctrl+,

export const toast = signal("");
let timer: number | undefined;
export function notify(text: string) {
  clearTimeout(timer);
  toast.set(text);
  timer = setTimeout(() => toast.set(""), M.toast);
}

// 第一次换粒度前的提示：读到「看过」之前不出现（免得启动时闪一下）；换过一次粒度就记下，以后不再出现
const STEP_TIP = "mark.tip.step";
export const STEP_TIP_TEXT = "↑ 选大一圈 · ↓ 选小一圈";
export const stepTip = signal(false);
export async function loadStepTip() {
  stepTip.set((await Storage.getItem(STEP_TIP)) !== "1");
}
export function stepTipSeen() {
  if (!stepTip()) return;
  stepTip.set(false);
  void Storage.setItem(STEP_TIP, "1");
}

// path 为空时看项目列表，否则看那个项目文件夹；focus 为从审阅下拉点进来的那条，文件夹页滚到它并标出
export const library = signal<{ path?: string; focus?: number } | null>(null);
export const openLibrary = (path?: string, focus?: number) => library.set({ path, focus });
export const closeLibrary = () => library.set(null);

// 审阅下拉：把手下方列出当前组的批注。reviewEdit 为正在就地改的那条，改着的时候指针离开也不收
export const review = signal(false);
export const reviewEdit = signal<number | null>(null);
export const openReview = () => review.set(true);
export function closeReview() {
  reviewEdit.set(null);
  review.set(false);
}
