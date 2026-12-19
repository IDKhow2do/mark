/**
 * [INPUT]: 依赖 NSH 的 appInfo / openUrl / platform / signal / effect / untracked / computed，nsh/updater（查、下、装并重启，签名与 SHA-256 由它核对），
 *           system 的 osAsync().updateSigner（macOS：新版本与正在跑的 Mark 是不是同一个签名），pick 的 picking / draft（用户在不在标注），prefs 的更新渠道。
 * [OUTPUT]: 提供 UpdateSource / useUpdateSource（更新源的接缝，预览与测试换成替身）、channelsOn（设置里显不显示渠道）、UpdateState / updateState（更新的状态）、newVersion（新版本号）、hasUpdate（有新版本：齿轮上的点）、
 *           checkUpdate（查一次；manual 时失败也说）、applyUpdate（下载、核对、等闲下来再装）、startUpdates（启动时查一次，之后每 6 小时一次）、
 *           updateLine（设置与托盘共用的一句话）、EVERY（查的间隔）。
 * [POS]: 应用内更新。用 NSH 自带的更新器，不自己下载：版本只升不降、包的大小与 SHA-256 都由它验。
 *        更新源是 GitHub 上最新的正式版（nsh.json 的 updater.github，v* 标签的发布；nightly 是预发布，不算）。
 *        每夜版渠道要一把签清单的钥匙（NSH 的 channels 必须配 publicKey），还没配：source.channels 为 false 时不显示渠道、只查正式版。
 *        只在启动时、每 6 小时与用户点「检查更新」时联网。
 *        macOS 的授权绑在代码签名上：本机稳定签名的 Mark 只装同一签名的新版本，不满足就不装，说「请从源码构建更新」；
 *        ad hoc 签名的（GitHub 下载的）每个构建的授权本来就各算各的，照装，重启后再请用户开一次辅助功能。
 *        拾取中或输入框开着时不装：下好、核对过就等，用户闲下来再装并重启。失败一句话说清，旧版本留着。
 *        开发版与没配更新源的包不查（why 说原因）。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { appInfo, computed, effect, openUrl, platform, signal, untracked } from "nsh";
import { checkForUpdate, downloadUpdate, installAndRestart, shellInfo } from "nsh/updater";
import { draft, picking } from "./pick";
import { prefs, type Channel } from "./prefs";
import { osAsync } from "./system";

export const EVERY = 6 * 60 * 60 * 1000; // 每 6 小时查一次

export type Found = { version: string; notes: string | null; url: string; canInstall: boolean };
export type UpdateSource = {
  channels: boolean; // 能不能选每夜版（包里配了 updater.channels）
  why(): string | null; // 不查更新的原因（开发版、包里没配更新源）；能查时为 null
  check(channel: Channel): Promise<Found | null>; // 清单签名不对、连不上时拒绝
  download(progress: (fraction: number | null) => void): Promise<void>; // 大小或 SHA-256 不对时拒绝
  signer(): Promise<string | null>; // 下好的新版本能不能装：null 可以，否则是原因
  install(): Promise<void>; // 装好并重启（不返回）；失败时拒绝，旧版本留着
};

// ---- 真的更新源：nsh/updater，读 nsh.json 的 updater.github ----
const real: UpdateSource = {
  channels: false, // 配了签清单的钥匙与 updater.channels 后改成 true
  why: () =>
    appInfo().development ? "开发版不检查更新" : shellInfo().version === null ? "这个版本没带自动更新，新版本请到 GitHub 下载" : null,
  check: async (channel) => {
    const u = await checkForUpdate({ locale: prefs().lang, ...(channel === "nightly" ? { channel } : {}) });
    return u && { version: u.version, notes: u.notes ?? null, url: u.url, canInstall: u.canInstall };
  },
  download: (progress) => downloadUpdate(({ received, total }) => progress(total ? received / total : null)),
  signer: () => (platform.os === "macos" ? osAsync().updateSigner(appInfo().id ?? "") : Promise.resolve(null)),
  install: () => installAndRestart(),
};
let source = real;
export const useUpdateSource = (s: UpdateSource) => (source = s);
export const channelsOn = () => source.channels;

export type UpdateState =
  | { kind: "off"; why: string }
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest" }
  | { kind: "available"; found: Found }
  | { kind: "downloading"; found: Found; progress: number | null }
  | { kind: "waiting"; found: Found } // 下好、核对过，等用户标完
  | { kind: "installing"; found: Found }
  | { kind: "failed"; found?: Found; text: string; retry: boolean };
export const updateState = signal<UpdateState>({ kind: "idle" });
// 新版本号（下载进度变了也不变，托盘只跟着它重建）
export const newVersion = computed(() => {
  const s = updateState();
  return "found" in s && s.found ? s.found.version : null;
});
// 有新版本（含下载中、等着装、下载失败）：把手审阅下拉与面板的齿轮、设置的「关于」上各一个小点
export const hasUpdate = computed(() => !!newVersion() && updateState().kind !== "installing");

// NSH 的错误只有英文说明：签名与校验类的单独说
const badSignature = (e: unknown) => /signature|sha-?256|checksum|does not match|mismatch/i.test(String((e as Error)?.message ?? e));

/** 查一次。manual（用户点的）时失败也写出来；后台查失败不打扰，回到之前的样子。下载、等装、装的途中不查。 */
export async function checkUpdate(manual: boolean): Promise<UpdateState> {
  const why = source.why();
  if (why) {
    updateState.set({ kind: "off", why });
    return updateState();
  }
  const before = updateState();
  if (["checking", "downloading", "waiting", "installing"].includes(before.kind)) return before;
  updateState.set({ kind: "checking" });
  try {
    const found = await source.check(source.channels ? prefs().channel : "stable");
    updateState.set(found ? { kind: "available", found } : { kind: "latest" });
  } catch (e) {
    if (manual)
      updateState.set({ kind: "failed", text: badSignature(e) ? "新版本的签名对不上，没有更新" : "没连上更新服务器，稍后再试", retry: true });
    else updateState.set(before.kind === "failed" && !before.found ? { kind: "idle" } : before);
  }
  return updateState();
}

/** 用户点「更新」：下载（带进度）→ 核对签名 → 等用户闲下来再装并重启。哪一步不成都停下，说一句，旧版本留着。 */
export async function applyUpdate() {
  const s = updateState();
  const found = s.kind === "available" || (s.kind === "failed" && s.retry) ? s.found : undefined;
  if (!found) return;
  if (!found.canInstall) {
    // 装在没有写权限的地方：只能手动下载
    void openUrl(found.url).catch(() => false);
    return;
  }
  updateState.set({ kind: "downloading", found, progress: 0 });
  try {
    await source.download((progress) => updateState.set({ kind: "downloading", found, progress }));
  } catch (e) {
    const text = badSignature(e) ? "下载的新版本没通过校验，还在用当前版本" : "下载没成功，还在用当前版本";
    updateState.set({ kind: "failed", found, text, retry: true });
    return;
  }
  const refused = await source.signer().catch(() => "核对不了新版本的签名，请从源码构建更新");
  if (refused) {
    updateState.set({ kind: "failed", found, text: refused, retry: false });
    return;
  }
  updateState.set({ kind: "waiting", found });
}

async function install(found: Found) {
  updateState.set({ kind: "installing", found });
  try {
    await source.install();
  } catch {
    updateState.set({ kind: "failed", found, text: "没装上，还在用当前版本", retry: true });
  }
}

/** 启动时调用一次：查一次，之后每 6 小时一次；下好的新版本等用户不在标注时再装。 */
export function startUpdates() {
  // 拾取中、输入框开着都不装：重启会丢掉正在标的那条
  effect(() => {
    const s = updateState();
    if (s.kind !== "waiting" || picking() || draft()) return;
    untracked(() => void install(s.found));
  });
  void checkUpdate(false).then((s) => {
    if (s.kind !== "off") setInterval(() => void checkUpdate(false), EVERY);
  });
}

/** 设置与托盘共用的一句话。 */
export function updateLine(s: UpdateState): string {
  switch (s.kind) {
    case "off":
      return s.why;
    case "idle":
      return "启动时与每 6 小时查一次";
    case "checking":
      return "正在检查…";
    case "latest":
      return "已是最新版本";
    case "available":
      return `有新版本 ${s.found.version}`;
    case "downloading":
      return s.progress === null ? `正在下载 ${s.found.version}…` : `正在下载 ${s.found.version} · ${Math.round(s.progress * 100)}%`;
    case "waiting":
      return `${s.found.version} 下载好了，标完这一条就重启更新`;
    case "installing":
      return `正在安装 ${s.found.version}，马上重启`;
    case "failed":
      return s.text;
  }
}
