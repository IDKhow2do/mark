/**
 * [INPUT]: 依赖 pick 的 picking / stop、dock 的 ghost / landing（盖满整屏的层开没开）、system 的 os()（overlayBeat），ui 的 notify，NSH effect / untracked。
 * [OUTPUT]: 提供 guardOverlay（启动时调一次）。
 * [POS]: 拾取层看门狗的界面一半。盖满整屏的层（拾取层、拖把手时的影子层）开着时每 BEAT 报一次，关上时报一次 false。
 *        系统层（os/src/mac/watchdog.rs）1.5 秒收不到报、按了 Esc 层还在、或主线程卡住时自己收起层或退出进程，不靠这里活着。
 *        报的返回值说刚被救过：退出拾取并说一句，界面状态回到正常。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { effect, untracked } from "nsh";
import { ghost, landing } from "./dock";
import { picking, stop } from "./pick";
import { os } from "./system";
import { notify } from "./ui";

// 不是视觉值：报的间隔。系统层 1.5 秒收不到就当界面停摆
const BEAT = 250;

export function guardOverlay() {
  let timer: ReturnType<typeof setInterval> | null = null;
  const beat = (up: boolean) => {
    if (!os().overlayBeat(up)) return;
    if (picking()) stop();
    notify("Mark 刚才卡住了，已收起拾取层");
  };
  effect(() => {
    const up = picking() || !!ghost() || !!landing();
    untracked(() => {
      if (up && !timer) {
        beat(true);
        timer = setInterval(() => beat(true), BEAT);
      } else if (!up && timer) {
        clearInterval(timer);
        timer = null;
        beat(false);
      }
    });
  });
}
