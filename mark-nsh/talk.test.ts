/**
 * [INPUT]: 依赖 nsh/test、talk 的读键与听写（tickTalk、useTalkClock）、pick 的拾取与草稿、system 的 install / asyncOf、os.mock.ts 的假屏幕与假听写（pressPushKey、speech）。
 * [OUTPUT]: 验证按住说话：⌃ 单独按住够 M.talkHold 才开始听，没有输入框时先选中指针下的元素；边说边进输入框，松开收尾，接在已写的话后面；
 *           短按、组合键不算，组合键中途作废并恢复原话；没授权时输入框上写原因；Esc 退出时关掉麦克风。
 * [POS]: 按住说话的单测。键与听写都由替身给；按住多久用手拨的钟，读键由测试自己调 tickTalk，不靠真实计时器，慢机器上结果一样。
 *        后台的开始与停止听写是 Promise，等状态成立（until），不等固定时长。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, test } from "nsh/test";
import { M } from "./design";
import { createMockOS, type MockOptions, type MockOS } from "./os.mock";
import { chosen, draft, hover, say, start, stop } from "./pick";
import { asyncOf, install } from "./system";
import { joinSpoken, talk, tickTalk, unwatchTalk, useTalkClock } from "./talk";

const BUY = { x: 960, y: 540 }; // 「立即购买」按钮
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// 等到状态成立（慢的机器上后台的 Promise 与悬停的计时器会晚到）：最多 10 秒，每 20ms 看一次
async function until(ready: () => boolean, ms = 10_000) {
  for (const end = Date.now() + ms; !ready(); await wait(20)) if (Date.now() > end) throw new Error("等不到状态");
}
const HELD = { held: true, alone: true };
const UP = { held: false, alone: false };
const COMBO = { held: true, alone: false }; // ⌃A 之类

// 手拨的钟：press 按下或松开后读一次键，hold 拨过 ms 再读一次
let clock = 0;
useTalkClock(() => clock);
let mock: MockOS;
const press = (k: typeof HELD) => (mock.pressPushKey(k), tickTalk());
const hold = (ms: number) => ((clock += ms), tickTalk());

async function setup(speech: MockOptions["speech"] = { words: "把按钮改成蓝色" }) {
  mock = createMockOS({ speech });
  install(mock, asyncOf(mock));
  mock.movePointer(BUY);
  await start();
  hover(BUY);
  await until(() => !!chosen());
  return mock;
}
function finish() {
  unwatchTalk();
  stop();
}
// 按住够久：开始听并等麦克风开好
async function talkNow() {
  press(HELD);
  hold(M.talkHold);
  await until(() => mock.listening());
}

test("按住 ⌃ 够久：先选中指针下的元素，边说边进输入框，松开收尾", async () => {
  await setup();
  press(HELD);
  hold(M.talkHold / 2);
  expect(mock.listening()).toBe(false); // 还没按够
  expect(draft()).toBe(null);
  hold(M.talkHold / 2);
  await until(() => mock.listening());
  expect(draft()?.kind).toBe("element");
  expect(draft()?.rect).toEqual({ x: 900, y: 524, w: 120, h: 32 });
  expect(talk()?.listening).toBe(true);
  for (let i = 0; i < 3; i++) tickTalk();
  expect(say().length).toBeGreaterThan(0); // 中间结果已进输入框
  press(UP);
  await until(() => !mock.listening() && talk() === null);
  expect(say()).toBe("把按钮改成蓝色");
  finish();
});

test("接在已写的话后面；中文直接接，英文隔空格", async () => {
  expect(joinSpoken("这里", "改成蓝色")).toBe("这里改成蓝色");
  expect(joinSpoken("make it", "blue")).toBe("make it blue");
  expect(joinSpoken("", " 蓝色 ")).toBe("蓝色");
  expect(joinSpoken("原话", "")).toBe("原话");
  await setup();
  await talkNow();
  press(UP);
  await until(() => say() === "把按钮改成蓝色");
  say.set("按钮太小");
  await talkNow();
  press(UP);
  await until(() => !mock.listening() && talk() === null);
  expect(say()).toBe("按钮太小把按钮改成蓝色");
  finish();
});

test("短按与组合键不算；组合键中途作废，输入框回到原话", async () => {
  await setup();
  press(HELD);
  hold(M.talkHold / 3);
  press(UP);
  hold(M.talkHold * 2);
  expect(draft()).toBe(null); // 短按：什么也没发生
  press(COMBO);
  hold(M.talkHold * 2);
  expect(draft()).toBe(null);
  expect(mock.listening()).toBe(false);
  press(UP);
  // 听到一半按成组合键：作废，原话不动
  await talkNow();
  press(COMBO);
  await until(() => !mock.listening());
  expect(say()).toBe("");
  expect(talk()).toBe(null);
  finish();
});

test("没授权：不开麦克风，输入框上写去哪开", async () => {
  await setup({ error: "没有麦克风授权：系统设置 › 隐私与安全性 › 麦克风" });
  press(HELD);
  hold(M.talkHold);
  await until(() => talk()?.listening === false);
  const now = talk();
  expect(now && !now.listening ? now.error : "").toContain("麦克风");
  expect(mock.listening()).toBe(false);
  expect(draft()?.kind).toBe("element"); // 输入框照样开着，可以打字
  press(UP);
  finish();
});

test("Esc 退出拾取：麦克风关掉，不留在听", async () => {
  await setup();
  await talkNow();
  stop();
  tickTalk(); // 拾取一关，下一次读键就收起
  await until(() => !mock.listening());
  expect(talk()).toBe(null);
  mock.pressPushKey(UP);
  unwatchTalk();
});
