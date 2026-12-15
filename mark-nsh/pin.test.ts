/**
 * [INPUT]: 依赖 nsh/test、dock 的 useScreens（一块 2 倍屏）、pin.ts 的钉图状态与动作、snip.ts 的纯几何（handleAt / resizeBy / snapRect / clipTo）、os.mock.ts 的假剪贴板，system 的 install。
 * [OUTPUT]: 验证钉图绕指针缩放（指针下那一点不动，夹在 10%–800%）、⌘0 回到 100%、透明度夹在 20%–100%、挪动、关掉；
 *           钉住剪贴板图只在调用时读剪贴板，按屏幕倍数换成 pt、放在指针处并夹进可见区，没有图时说一句；
 *           截图选区的把手、拖把手改大小（翻过对边仍为正）、悬停吸附往外一级（太小的元素不算）、夹进屏幕。
 * [POS]: 钉图与截图选区的算术单测，不开窗口。端到端在 snip.test.tsx。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { expect, test } from "nsh/test";
import { useScreens } from "./dock";
import { createMockOS } from "./os.mock";
import { addPin, closePin, fadePin, movePin, pinClipboard, pinRect, pins, resetPin, zoomPin } from "./pin";
import { clipTo, handleAt, resizeBy, snapRect } from "./snip";
import { install } from "./system";

const one = () => pins()[pins().length - 1]!;
const settle = () => new Promise((r) => setTimeout(r, 0));

test("绕指针缩放：指针下那一点不动；夹在 10%–800%；⌘0 回到 100%；透明度夹在 20%–100%", () => {
  pins.set([]);
  const p = addPin("/tmp/x/pin-1.png", { x: 100, y: 100, w: 200, h: 100 });
  const anchor = { x: 150, y: 125 }; // 图里 (50, 25) 处
  zoomPin(p.id, 2, anchor);
  expect(one().zoom).toBe(2);
  expect(pinRect(one())).toEqual({ x: 50, y: 75, w: 400, h: 200 });
  // 指针下仍是图里 (50, 25)：50 + 50×2 = 150，75 + 25×2 = 125
  expect(one().at.x + 50 * one().zoom).toBe(anchor.x);
  expect(one().at.y + 25 * one().zoom).toBe(anchor.y);
  for (let i = 0; i < 10; i++) zoomPin(p.id, 2, anchor);
  expect(one().zoom).toBe(8);
  for (let i = 0; i < 20; i++) zoomPin(p.id, 0.5, anchor);
  expect(one().zoom).toBe(0.1);
  resetPin(p.id);
  expect(one().zoom).toBe(1);
  expect(pinRect(one()).w).toBe(200);
  fadePin(p.id, -0.5);
  expect(one().opacity).toBe(0.5);
  fadePin(p.id, -1);
  expect(one().opacity).toBe(0.2);
  fadePin(p.id, 5);
  expect(one().opacity).toBe(1);
  movePin(p.id, { x: 10, y: 20 });
  expect(one().at).toEqual({ x: 10, y: 20 });
  closePin(p.id);
  expect(pins()).toEqual([]);
});

test("钉住剪贴板图：按屏幕倍数换成 pt，放在指针处并夹进可见区；没有图时说一句、不钉", async () => {
  pins.set([]);
  const mock = createMockOS({ clipboardImage: () => ({ w: 1280, h: 800 }) });
  install(mock);
  useScreens([{ id: "1", frame: { x: 0, y: 0, w: 1920, h: 1080 }, visible: { x: 0, y: 25, w: 1920, h: 1055 }, scale: 2 }]);
  mock.movePointer({ x: 1900, y: 20 }); // 右上角：要往里夹
  await pinClipboard();
  await settle();
  const p = one();
  expect(p.base).toEqual({ w: 640, h: 400 }); // 2 倍屏
  const r = pinRect(p);
  expect(r.x + r.w).toBeLessThanOrEqual(1920);
  expect(r.y).toBeGreaterThanOrEqual(25); // 菜单栏下面
  expect(p.path).toMatch(/^\/tmp\/mark-mock\/snip\/pin-\d+\.png$/);

  pins.set([]);
  install(createMockOS({ clipboardImage: () => null }));
  await pinClipboard();
  expect(pins()).toEqual([]);
});

test("截图选区：把手、拖把手改大小（翻过对边仍为正）、吸附往外一级、夹进屏幕", () => {
  const r = { x: 100, y: 100, w: 200, h: 100 };
  expect(handleAt(r, { x: 100, y: 100 })).toBe("nw");
  expect(handleAt(r, { x: 203, y: 197 })).toBe("s");
  expect(handleAt(r, { x: 150, y: 150 })).toBe(null);
  expect(resizeBy(r, "se", 50, 20)).toEqual({ x: 100, y: 100, w: 250, h: 120 });
  expect(resizeBy(r, "w", 300, 0)).toEqual({ x: 300, y: 100, w: 100, h: 100 }); // 左边拖过右边
  const screen = { x: 0, y: 0, w: 1920, h: 1080 };
  expect(clipTo({ x: -50, y: 1000, w: 200, h: 200 }, screen)).toEqual({ x: 0, y: 1000, w: 150, h: 80 });
  expect(clipTo({ x: 2000, y: 0, w: 10, h: 10 }, screen)).toBe(null);
  const el = (w: number, h: number) => ({ frame: { x: 10, y: 10, w, h } }) as any;
  const win = { title: "w", frame: { x: 0, y: 0, w: 800, h: 600 } };
  // 最深的太小（一个字），取外一层
  expect(snapRect({ chain: [el(8, 12), el(120, 32)], window: win } as any, screen)).toEqual({ x: 10, y: 10, w: 120, h: 32 });
  // 都太小：窗口；什么都没有：整块屏
  expect(snapRect({ chain: [el(8, 12)], window: win } as any, screen)).toEqual(win.frame);
  expect(snapRect({ chain: [] } as any, screen)).toEqual(screen);
});
