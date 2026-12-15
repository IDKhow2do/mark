#!/usr/bin/env node
// [INPUT]: 依赖 Node（child_process、fs）、swiftc、nsh 0.9.0（打包 ../Probe.tsx）、同目录的 Fixture.swift 与 drive.swift。
// [OUTPUT]: node proof/run.mjs [--no-build] [--watchdog | --snip | --picker]：在本机真实屏幕上按用户的用法走一遍 Mark 的拾取，让夹具「改过了」拍改后图对照，
//           再走 ⇧ 单击合成一条、⌘ 拖动挪到这里、按住 ⌃ 说话、拖把手（收起、换边一跳、三处磁吸、角上落成细条，连拍逐帧），
//           最后验看门狗：界面线程停摆时拾取层 3 秒内收起、键鼠回到夹具；主线程卡住时进程退出、拾取层消失（--watchdog 只跑这两步）；--snip 只验截图与钉图（复制会换掉剪贴板，故不进整套；跑完删掉截下的整块屏）。逐条打印 PASS / FAIL，有 FAIL 以 1 退出；
//           产物（过程截图 sN-*.png、拖把手的连拍 s14-*-NN.png、日志、批注里的图）都在 /tmp/mark-proof。连拍只画夹具与验收用的 Mark 的窗口。
// [POS]: mark-nsh 的真机验收。自建夹具应用、打包验收用的 Mark（Probe.tsx，项目文件夹在 /tmp、不注册 ⌥⌘M、不碰剪贴板），
//        只向这两个进程发合成输入（drive 每一步都核对），跑完退出二者。不按 ⌘V：系统粘贴事件会带上用户剪贴板里的内容。不碰用户的应用、用户的 Mark 与 ~/Mark。
//        验收包删掉 mark:// 链接的登记再签名，不跟用户的 Mark 抢链接；也不 open mark:// 链接（会交给用户的 Mark）。
//        要求屏幕没锁、本终端有辅助功能与屏幕录制授权；会把夹具叫到前台。用户一动键鼠就中止（drive 看 HID 空闲时间）：
//        不再发事件，退出二者，删掉过程截图，打印 ABORTED: user input 并以 3 退出。不进 verify.sh。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MARK = path.resolve(HERE, "..");
const OUT = "/tmp/mark-proof";
const FIX = `${OUT}/Fixture.app`;
const PROBE = process.env.MARK_PROBE ?? `${OUT}/out/MarkProbe.app/Contents/MacOS/MarkProbe`; // 可换成别的验收包（比如修之前的）
const build = !process.argv.includes("--no-build");
const watchdogOnly = process.argv.includes("--watchdog"); // 只验看门狗（十五、十六），十几秒跑完
const pickerOnly = process.argv.includes("--picker"); // 只开截图、开形状的菜单与自选取色器、拍下来就 Esc 退：不复制，不碰剪贴板
const snipOnly = pickerOnly || process.argv.includes("--snip"); // 只验截图与钉图（十八）：会换掉剪贴板里的东西，所以不进整套
const PICKER_DONE = Symbol("picker done");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let aborted = false;
const pass = (what) => console.log("PASS", what);
const fail = (what) => (failed++, console.log("FAIL", what));
const check = (ok, what) => (ok ? pass(what) : fail(what));

// ---- 构建 ----
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (/^s\d.*\.png$|\.log$/.test(f)) fs.rmSync(`${OUT}/${f}`);
for (const f of fs.readdirSync(OUT)) if (f.startsWith("批注 ")) fs.rmSync(`${OUT}/${f}`, { recursive: true, force: true });
if (build || !fs.existsSync(`${OUT}/drive`)) execFileSync("swiftc", ["-O", `${HERE}/drive.swift`, "-o", `${OUT}/drive`], { stdio: "inherit" });
if (build || !fs.existsSync(FIX)) {
  fs.rmSync(FIX, { recursive: true, force: true });
  fs.mkdirSync(`${FIX}/Contents/MacOS`, { recursive: true });
  execFileSync("swiftc", ["-O", `${HERE}/Fixture.swift`, "-o", `${FIX}/Contents/MacOS/Fixture`], { stdio: "inherit" });
  fs.writeFileSync(
    `${FIX}/Contents/Info.plist`,
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.stem.mark.fixture</string>` +
      `<key>CFBundleName</key><string>MarkFixture</string><key>CFBundleExecutable</key><string>Fixture</string>` +
      `<key>CFBundlePackageType</key><string>APPL</string><key>NSPrincipalClass</key><string>NSApplication</string></dict></plist>`,
  );
  execFileSync("codesign", ["--force", "--sign", "-", FIX]);
}
if (build || !fs.existsSync(PROBE)) {
  execFileSync("nsh", ["package", "Probe.tsx", "--target", "macos", "--name", "MarkProbe", "--id", "dev.stem.mark.probe", "-o", `${OUT}/out`], {
    cwd: MARK,
    stdio: "inherit",
  });
  // 验收包不认 mark:// 链接：删掉 nsh.json 带进来的 CFBundleURLTypes 再签名，系统不会把用户的链接交给它
  const app = `${OUT}/out/MarkProbe.app`;
  try {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", "Delete :CFBundleURLTypes", `${app}/Contents/Info.plist`], { stdio: "ignore" });
  } catch {}
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "ignore" });
}

// ---- 驱动与日志 ----
const env = { ...process.env };
// 用户一动键鼠就停（drive 比对 HID 空闲时间与上一个合成事件）：不再发任何事件，退出夹具与验收用的 Mark
class Aborted extends Error {}
function drive(...args) {
  let out;
  try {
    out = execFileSync(`${OUT}/drive`, args.map(String), { env, encoding: "utf8" }).trim();
  } catch (e) {
    out = String(e.stdout ?? "") + String(e.message ?? "");
  }
  if (out.includes("DRIVE abort: user input")) throw new Aborted("ABORTED: user input");
  if (out.includes("DRIVE abort") || out.includes("Command failed")) throw Error(out);
  return out;
}
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n") : []);
const proof = () =>
  lines(`${OUT}/probe.log`)
    .filter((l) => l.includes("PROOF "))
    .map((l) => JSON.parse(l.slice(l.indexOf("PROOF ") + 6)));
const keysToFixture = () => lines(`${OUT}/fixture.log`).filter((l) => l.startsWith("FIXTURE key")).length;
async function until(test, what, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    drive("user");
    const found = test();
    if (found) return found;
  }
  throw Error("等不到：" + what);
}
const last = (what) => proof().filter((p) => p.what === what).at(-1);
const after = (n, what, test = () => true) => () => proof().slice(n).find((p) => p.what === what && test(p));
const since = (n, what) => proof().slice(n).filter((p) => p.what === what);
// 打下一段日志的位置；之后只看新的
const mark = () => proof().length;
function screenshot(name, r) {
  const x = Math.max(0, Math.round(r.x)),
    y = Math.max(0, Math.round(r.y));
  execFileSync("screencapture", ["-x", "-R", `${x},${y},${Math.round(r.w)},${Math.round(r.h)}`, `${OUT}/${name}.png`]);
}
const union = (a, b) => {
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
const grow = (r, d) => ({ x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d });
// 输入框挨着框：下边外侧 10pt、上边外侧 10pt，或在框里
function beside(c, r) {
  const below = Math.abs(c.y - (r.y + r.h + 10)) <= 1;
  const above = Math.abs(c.y + c.h - (r.y - 10)) <= 1;
  const inside = c.x >= r.x - 1 && c.y >= r.y - 1 && c.x + c.w <= r.x + r.w + 1 && c.y + c.h <= r.y + r.h + 1;
  return below ? "below" : above ? "above" : inside ? "inside" : null;
}
const stat = (s) => Object.fromEntries([...s.matchAll(/(\w+)=([\d.]+)/g)].map((m) => [m[1], Number(m[2])]));
const saves = (n) => since(n, "saved");
// 审阅下拉里的行（辅助功能树里标识为 review-row-N 的元素）
const reviewRows = () => drive("ax").split("\n").filter((l) => /^DRIVE ax review-row-\d+ /.test(l));

// ---- 开始：没锁屏、用户的 Mark 没在拾取 ----
drive("check");
// 从这一刻起看着用户：之后任何真人键鼠都会让下一步中止
fs.writeFileSync(`${OUT}/last-post`, String(Date.now() / 1000));
let fixture, probe;
let dragging = null; // 分步拖把手时按着的鼠标键：中途出错或中止就在这里松开
try {
  execFileSync("open", ["-n", "--stdout", `${OUT}/fixture.log`, "--stderr", `${OUT}/fixture.log`, FIX]);
  const ready = await until(() => lines(`${OUT}/fixture.log`).find((l) => l.startsWith("FIXTURE ready")), "夹具启动");
  fixture = Number(/pid=(\d+)/.exec(ready)[1]);
  env.FX_PID = String(fixture);
  await sleep(500);
  const [bx, by, bw, bh] = drive("bounds").split("\n")[0].split(" ").slice(2).map(Number);
  const win = { x: bx, y: by, w: bw, h: bh };
  console.log("夹具窗口", win);
  const front = () => drive("front").includes(`DRIVE front ${fixture} `);
  // 夹具里的东西（与 Fixture.swift 的布局一致）
  const BUTTON = { x: bx + bw * 0.18, y: by + 28 + (bh - 28) * 0.4 };
  const LABEL = { x: bx + bw * 0.3, y: by + bh * 0.2 };
  const HEAD = { x0: bx + 55, x1: bx + 770, y: by + 28 + 112 }; // 大字那一行，从左边空白拖到右边空白
  const EMPTY = { x0: bx + 720, y0: by + 450, x1: bx + 880, y1: by + 560 }; // 右下角没有字的青色空白
  const SLOW = { x: bx + 360, y: by + 28 + 240 }; // 夹具的「慢识字」开关：开着时验收用的 Mark 识这扇窗口的字故意慢
  const TEXT_WARM = 300; // 预读好后再停一下才拖（人对准起点那个字也要这么久）
  // 夹具自己激活不了（系统不让）：先点一下它的空白处把它叫到前台，再启动验收用的 Mark
  drive("focus", bx + bw * 0.85, by + bh * 0.85);
  await until(front, "夹具成为前台");
  pass("夹具在前台");
  // 启动验收用的 Mark（看门狗退出它之后再启动一次，日志接着写）。
  // MARK_WATCHDOG_TEST：让「堵住主线程」的验收钩子生效（正式的 Mark 没有这个环境变量，钩子什么都不做）
  async function launchProbe(flag = "w") {
    const n0 = mark();
    const log = fs.openSync(`${OUT}/probe.log`, flag);
    probe = spawn(PROBE, [], { stdio: ["ignore", log, log], detached: false, env: { ...process.env, MARK_WATCHDOG_TEST: "1" } });
    env.PROBE_PID = String(probe.pid);
    await until(after(flag === "w" ? 0 : n0, "picking", (p) => p.on), "验收用的 Mark 开始拾取", 10000);
  }
  await launchProbe();
  check(front(), "开始拾取后前台仍是夹具");
  const keys0 = keysToFixture();
  // 再开始拾取：点把手上的「标注」，和用户一样
  // 点把手上的「文字」：先指一下把手让它展开，和人一样
  async function pressText() {
    if (!drive("ax").includes("DRIVE ax textToggle ")) {
      drive("hoverid", "pick");
      await until(() => drive("ax").includes("DRIVE ax textToggle "), "悬停把手后露出「文字」", 3000);
    }
    drive("press", "textToggle");
  }
  async function restart(what) {
    const n = mark();
    drive("press", "pick");
    await until(after(n, "picking", (p) => p.on), what);
    await sleep(300);
  }

  // 夹具挪没挪过（拍改后图那一步把它挪了 40×30）；--watchdog 时只验看门狗，夹具没挪
  let D = { x: 0, y: 0 };
  let n = 0;
  if (!watchdogOnly && !snipOnly) {
  // ---- 一：悬停。指针移到夹具的按钮上，高亮的是按钮 ----
  n = mark();
  drive("move", BUTTON.x - 40, BUTTON.y - 30, "wait", 120, "move", BUTTON.x, BUTTON.y);
  const hov = await until(after(n, "hovered", (p) => p.role === "AXButton"), "悬停高亮按钮");
  check(/夹具按钮/.test(hov.label ?? ""), `悬停高亮的是按钮（${hov.label}）`);
  await sleep(350);
  screenshot("s1-hover", win);
  const flips = since(n, "hovered").length;
  check(flips <= 3, `悬停到按钮只换了 ${flips} 次高亮（不闪）`);

  // ---- 一（续）：热区。「左键」「右键」共用 x=540 这条边；在共边上每 16ms 抖 ±3pt 抖 1 秒，高亮至多换一次 ----
  const SIDE = { edge: bx + 540, y: by + 28 + 240 };
  n = mark();
  drive("move", SIDE.edge - 30, SIDE.y, "wait", 200);
  await until(after(n, "hovered", (p) => p.label === "左键"), "悬停高亮「左键」");
  let seed = 7;
  const wobble = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 6 - 3;
  const path = [];
  for (let t = 0; t < 1000; t += 16) path.push("move", (SIDE.edge + wobble()).toFixed(1), SIDE.y, "wait", 16);
  n = mark();
  drive(...path);
  await sleep(300);
  const edgeFlips = since(n, "hovered").length;
  console.log(`共边抖动 1 秒（±3pt，每 16ms 一步）：高亮换了 ${edgeFlips} 次`);
  check(edgeFlips <= 1, `共边抖动 1 秒高亮只换了 ${edgeFlips} 次`);
  drive("move", SIDE.edge + 40, SIDE.y);
  await until(() => last("hovered")?.label === "右键", "走进「右键」里就换过去", 2000);
  pass("走进「右键」里高亮跟过去");

  // ---- 二：框区域，打字，回车记下；核对两张图与框里的字 ----
  n = mark();
  drive("drag", bx + bw * 0.04, by + bh * 0.12, bx + bw * 0.8, by + bh * 0.34);
  const area = await until(after(n, "draft", (p) => p.open), "框区域后出现输入框");
  check(area.kind === "area", "框出来的是区域");
  check(area.window?.title === "Mark 验收夹具", `目标窗口是夹具（${area.window?.title}）`);
  check(!!beside(area.composer, area.rect), `输入框挨着框（${beside(area.composer, area.rect)}）`);
  await until(after(n, "takeKeyboard"), "输入框出现时要键盘");
  check(last("takeKeyboard").key === true, "拾取层拿到键盘（不激活 Mark）");
  await sleep(400);
  screenshot("s2-area", union(win, area.composer));
  drive("type", "夹具区域ok");
  await until(() => last("say")?.text === "夹具区域ok", "打的字进了输入框");
  pass("打字到了输入框");
  check(keysToFixture() === keys0, "按键没有漏给夹具");
  check(front(), "打字时前台仍是夹具");
  drive("key", "return");
  await until(after(n, "saved", (p) => p.item.say === "夹具区域ok" && p.item.overview && p.item.shots.length === 1), "回车记下并切图", 10000);
  pass("回车记下并切图");
  const saved = await until(after(n, "saved", (p) => p.item.say === "夹具区域ok" && p.item.overview && p.item.shots.length === 1 && p.item.text), "补写框里的字", 30000);
  // 同一扇窗口一张全貌图（shots/overview-k.png，上面画编号框），框得小的另有细节图 NNN-crop.png
  const overviewPath = `${saved.path}/shots/overview-${saved.item.overview.k}.png`;
  await until(() => fs.existsSync(overviewPath), "全貌图写好", 10000);
  const shots = [overviewPath, `${saved.path}/${saved.item.shots[0]}`];
  check(saved.item.shots[0].endsWith("-crop.png"), "框得小，另有细节图");
  check(saved.item.overview.area.w === win.w && saved.item.overview.area.h === win.h, `全貌图盖住整扇夹具窗口（${JSON.stringify(saved.item.overview.area)}）`);
  check(/夹具/.test(saved.item.place ?? ""), `位置说明：${saved.item.place}`);
  check(/FIXTURE/.test(saved.item.text ?? ""), `框里的字：${JSON.stringify(saved.item.text)}`);
  const [context, crop] = shots.map((f) => drive("inspect", f));
  console.log("  ", context.split("\n")[0], "\n  ", crop.split("\n")[0]);
  check(stat(context).teal > 0.5 && stat(context).red > 0, "全貌图是夹具窗口（青色过半）且画了朱红框");
  check(stat(crop).teal > 0.3 && stat(crop).white > 0.01, "局部图是夹具的白字青底，不是后面的应用");

  // ---- 三：紧接着快速单击按钮，写字后 Esc：整条丢掉，冻结的截图释放，退出拾取 ----
  await until(() => last("picking")?.on && !last("draft")?.open, "仍在拾取");
  n = mark();
  drive("click", BUTTON.x, BUTTON.y);
  const element = await until(after(n, "draft", (p) => p.open), "单击后出现输入框");
  console.log("   单击选中", element.kind, JSON.stringify(element.rect));
  check(element.kind === "element" && element.rect.w < win.w / 2, "单击选中的是按钮，不是整扇窗口（快速点击不沿用上一处的悬停）");
  check(!!beside(element.composer, element.rect), `输入框挨着所选（${beside(element.composer, element.rect)}）`);
  drive("type", "不要这条");
  await until(() => last("say")?.text === "不要这条", "第二条的字");
  drive("key", "esc");
  await until(after(n, "picking", (p) => !p.on), "Esc 退出拾取");
  pass("Esc 退出拾取");
  await until(after(n, "dropFrozen"), "Esc 释放冻结的截图");
  pass("Esc 释放了冻结的截图");
  check(!saves(n).length, "Esc 的那条没有记下");

  // ---- 四：点把手「标注」再开始；选中后什么都不写直接 Esc：什么都不记 ----
  await restart("点「标注」再开始拾取");
  check(front(), "点把手开始拾取后前台仍是夹具");
  n = mark();
  drive("click", LABEL.x, LABEL.y);
  await until(after(n, "draft", (p) => p.open), "选中大字");
  drive("key", "esc");
  await until(after(n, "picking", (p) => !p.on), "空着 Esc 退出");
  await until(after(n, "dropFrozen"), "空着 Esc 释放截图");
  check(!saves(n).length, "空着 Esc 什么都不记");

  // ---- 五：没写字回车不记；长批注：⇧回车换行，长到 8 行为止再滚动，回车记下全部 ----
  await restart("再开始拾取（长批注）");
  n = mark();
  drive("click", BUTTON.x, BUTTON.y);
  const first = await until(after(n, "draft", (p) => p.open), "长批注的输入框");
  drive("key", "return");
  await until(after(n, "nudge", (p) => p.on), "空回车在输入框里提醒");
  check(!saves(n).length && !since(n, "toast").some((p) => p.text), "没写字回车不记，提醒写在输入框里（不弹提示条）");
  await sleep(300);
  screenshot("s5-nudge", grow(union(first.rect, first.composer), 24));
  const LINES = 12;
  const text = Array.from({ length: LINES }, (_, i) => `第${i + 1}行要改`);
  // 每行打完等它进了输入框再换行（人的速度）；换行后输入框长高，等它长完再打下一行
  for (let i = 0; i < LINES; i++) {
    drive("type", text[i]);
    await until(() => last("say")?.text === text.slice(0, i + 1).join("\n"), `第 ${i + 1} 行进了输入框`, 4000);
    if (i < LINES - 1) drive("key", "shiftreturn", "wait", 150);
  }
  await until(() => last("say")?.text === text.join("\n"), "十二行都进了输入框", 10000);
  pass("⇧回车换行，十二行都进了输入框");
  await sleep(400);
  const heights = since(n, "draft").filter((p) => p.open).map((p) => p.composer.h);
  const top = Math.max(...heights);
  console.log("   输入框高度", [...new Set(heights)].join(" → "));
  check(top > first.composer.h, `输入框长高了（${first.composer.h} → ${top}）`);
  check(top <= first.composer.h + 7 * 20 + 1, `长到 8 行为止（最高 ${top}）`);
  const tall = last("draft");
  const vis = last("screens").list[0].visible;
  check(tall.composer.y >= vis.y && tall.composer.y + tall.composer.h <= vis.y + vis.h, "长高后输入框仍在屏内");
  check(!!beside(tall.composer, tall.rect), `长高后仍挨着所选（${beside(tall.composer, tall.rect)}）`);
  screenshot("s5-long", grow(union(tall.rect, tall.composer), 24));
  drive("key", "return");
  await until(after(n, "saved", (p) => p.item.say === text.join("\n")), "十二行的批注记下");
  pass("回车记下十二行");

  // 粘贴图片不在这里验收：⌘V 读的是用户自己的剪贴板（系统粘贴事件带着里面的内容），只在无头测试里验

  // ---- 七：几乎整屏的框：输入框在框里右下角；Esc 放弃 ----
  n = mark();
  drive("drag", 24, 70, vis.x + vis.w - 24, vis.y + vis.h - 80);
  const whole = await until(after(n, "draft", (p) => p.open), "大框的输入框");
  check(beside(whole.composer, whole.rect) === "inside", `几乎整屏的框：输入框在框里（${JSON.stringify(whole.composer)}）`);
  drive("key", "esc");
  await until(after(n, "dropFrozen"), "大框放弃后释放");
  check(!saves(n).length, "大框 Esc 不记");
  await until(after(n, "picking", (p) => !p.on), "退出拾取");

  // ---- 文字：没在拾取时点把手上的「文字」，在夹具的大字上横着拖过去，记下的是那行字 ----
  n = mark();
  drive("hoverid", "pick");
  await until(() => drive("ax").includes("DRIVE ax textToggle "), "悬停把手后露出「文字」", 3000);
  drive("press", "textToggle");
  await until(after(n, "textOn", (p) => p.on), "文字开关打开");
  await until(after(n, "picking", (p) => p.on), "点「文字」即开始拾取");
  pass("没在拾取时点「文字」：开始拾取、文字开关开着");
  check(front(), "点「文字」后前台仍是夹具");
  const hint = drive("ax");
  check(hint.includes("框文字"), "文字模式的手势提示写着「拖动 框文字」");
  // 和人一样：指针先移到要选的字旁边（这时就在预读这扇窗口的字），再拖
  drive("move", HEAD.x0, HEAD.y);
  const warmed = await until(after(n, "layout", (p) => p.lines?.some((l) => /FIXTURE/.test(l.text))), "指针移到夹具上就预读了它的字", 6000);
  check(warmed.lines.every((l) => l.cuts === l.text.length + 1), "预读的每一行都带逐字分界");
  await sleep(TEXT_WARM);
  n = mark();
  drive("drag", HEAD.x0, HEAD.y, HEAD.x1, HEAD.y);
  const line = await until(after(n, "draft", (p) => p.open), "拖过大字后出现输入框", 8000);
  check(!since(n, "busy").length, "字已预读好：松手即出输入框，没有等识别");
  check(since(n, "selecting").some((p) => p.fragments >= 1), "拖动中就按字高亮");
  check(line.kind === "text", `拖过大字得到文字批注（${line.kind}）`);
  check(/FIXTURE/.test(line.text ?? "") && /夹具文字/.test(line.text ?? ""), `读到那行字：${JSON.stringify(line.text)}`);
  check(!!beside(line.composer, line.rect), `输入框挨着选中的字（${beside(line.composer, line.rect)}）`);
  drive("type", "文字一");
  await until(() => last("say")?.text === "文字一", "文字批注的字");
  drive("key", "return");
  const textSaved = await until(after(n, "saved", (p) => p.item.kind === "text"), "文字批注记下");
  check(/夹具文字/.test(textSaved.item.text ?? ""), "记下的文字批注带着原文");

  // ---- 文字：从一行中间拖到下一行中间，只取这一段（按阅读顺序） ----
  n = mark();
  const sel = since(0, "layout").filter((p) => p.lines?.some((l) => /BETA/.test(l.text))).at(-1);
  const L1 = sel?.lines.find((l) => /ALPHA/.test(l.text)) ?? { x: 180, y: 550, w: 380, h: 28 };
  const L2 = sel?.lines.find((l) => /BETA/.test(l.text)) ?? { x: 180, y: 580, w: 380, h: 28 };
  drive("drag", L1.x + L1.w * 0.45, L1.y + L1.h / 2, L2.x + L2.w * 0.55, L2.y + L2.h / 2);
  const span = await until(after(n, "draft", (p) => p.open), "跨行拖动后出现输入框", 8000);
  const st = span.text ?? "";
  console.log("   跨行选中", JSON.stringify(st));
  check(span.kind === "text" && st.includes("\n"), "跨行拖动得到两行文字");
  check(!st.startsWith("第一行") && !st.trimEnd().endsWith("two"), "从一行中间到另一行中间：不含起点前、终点后的字");
  check(/BETA/.test(st), "跨行选中包含第二行开头");
  if (span.fragments) check(span.fragments >= 2, `拖动时高亮分成 ${span.fragments} 段（每行一段，不是一个大框）`);
  await sleep(300);
  screenshot("s7-text-span", grow(union(L1, L2), 40));
  drive("key", "esc");
  await until(after(n, "picking", (p) => !p.on), "Esc 退出");

  // ---- 文字：拖过没有字的地方：框留着，就地说没读到，给「改成框区域」 ----
  await restart("再开始拾取（空白处框文字）");
  n = mark();
  await pressText();
  await until(after(n, "textOn", (p) => p.on), "拾取中打开文字开关");
  drive("drag", EMPTY.x0, EMPTY.y0, EMPTY.x1, EMPTY.y1);
  const miss = await until(after(n, "miss", (p) => p.on), "没读到字时就地提示", 8000);
  check(/没有读到文字/.test(miss.text ?? ""), `提示写在框旁：${miss.text}`);
  check(Math.abs(miss.at.y - EMPTY.y1) < 120 && Math.abs(miss.at.x - EMPTY.x0) < 400, `提示的位置挨着框（${JSON.stringify(miss.at)}）`);
  check(!since(n, "toast").some((p) => p.text), "没读到字不靠把手旁的提示条");
  await sleep(300);
  screenshot("s7-text-miss", grow({ x: EMPTY.x0, y: EMPTY.y0, w: EMPTY.x1 - EMPTY.x0, h: EMPTY.y1 - EMPTY.y0 }, 90));
  drive("press", "asArea");
  const asArea = await until(after(n, "draft", (p) => p.open), "改成框区域", 6000);
  check(asArea.kind === "area", "点「改成框区域」得到区域批注，框还是原来那块");

  // ---- 识字途中按 Esc：退出拾取，之后什么都不冒出来 ----
  drive("key", "esc");
  await until(after(n, "picking", (p) => !p.on), "Esc 退出");
  // 让夹具的字识得慢：拖完松手时字还没读好，框旁写「正在识别」，这时按 Esc
  drive("click", SLOW.x, SLOW.y);
  await until(() => lines(`${OUT}/fixture.log`).some((l) => l.startsWith("FIXTURE title") && l.includes("慢识字")), "夹具改成慢识字");
  await restart("再开始拾取（识字中 Esc）");
  n = mark();
  await pressText();
  await until(after(n, "textOn", (p) => p.on), "文字开关打开");
  drive("drag", L1.x + 4, L1.y + L1.h / 2, L2.x + L2.w - 4, L2.y + L2.h / 2);
  const busy = await until(after(n, "busy", (p) => p.on), "识字没好时框旁写着正在识别", 3000);
  check(Math.abs(busy.at.y - (L2.y + L2.h)) < 120, `「正在识别」写在框旁（${JSON.stringify(busy.at)}）`);
  check(last("textOn")?.reading === true, "识字中：提示条也写着正在识别");
  drive("key", "esc");
  await until(after(n, "picking", (p) => !p.on), "识字中 Esc 退出拾取");
  const quit = mark();
  await sleep(3500); // 等过慢识字的那一段，看会不会冒出东西
  check(!since(quit, "draft").some((p) => p.open) && !since(quit, "miss").some((p) => p.on), "识字中 Esc：之后没有输入框也没有提示冒出来");
  check(last("textOn")?.reading === false && last("miss")?.on === false, "识字中 Esc：正在识别与框旁的字都收起");
  drive("click", SLOW.x, SLOW.y);
  await until(() => lines(`${OUT}/fixture.log`).filter((l) => l.startsWith("FIXTURE title")).at(-1)?.includes("慢识字") === false, "夹具恢复正常识字");

  // ---- 拾取中把「文字」关掉：之后的拖动是框区域 ----
  await restart("再开始拾取（关掉文字）");
  n = mark();
  await pressText();
  await until(after(n, "textOn", (p) => p.on), "打开文字");
  await pressText();
  await until(after(n, "textOn", (p) => !p.on), "关掉文字");
  drive("drag", L1.x + 4, L1.y + 2, L2.x + L2.w - 4, L2.y + L2.h - 2);
  const off = await until(after(n, "draft", (p) => p.open), "关掉文字后拖动", 6000);
  check(off.kind === "area", `关掉文字后拖动是框区域（${off.kind}）`);
  drive("key", "esc");
  await until(after(n, "picking", (p) => !p.on), "Esc 退出");

  // ---- 八：审阅下拉：悬停把手展开，点 ⌄，列出这一组；点撤销删掉刚记下的一条 ----
  n = mark();
  drive("hoverid", "pick");
  await until(() => drive("ax").includes("DRIVE ax review "), "悬停把手后展开出 ⌄", 3000).catch((e) => {
    console.log(drive("ax"));
    throw e;
  });
  const fronts = { 悬停把手: front() };
  drive("press", "review");
  await until(after(n, "review", (p) => p.open), "审阅下拉打开");
  fronts.打开审阅下拉 = front();
  await sleep(500);
  const rows = reviewRows();
  check(rows.length === 3, `审阅下拉列出这一组的 3 条（${rows.length}）`);
  // 截下拉连同上面的把手：各行的范围往外放
  const boxes = rows.map((l) => l.split(" ").slice(3, 7).map(Number)).map(([cx, cy, w, h]) => ({ x: cx - w / 2, y: cy - h / 2, w, h }));
  if (boxes.length) {
    const r = boxes.reduce(union);
    screenshot("s8-review", { x: r.x - 30, y: r.y - 130, w: r.w + 60, h: r.h + 200 });
  }
  n = mark();
  drive("press", "undo");
  const undone = await until(after(n, "deleted"), "撤销删掉一条");
  pass(`撤销删掉了第 ${undone.n} 条`);
  await sleep(500);
  const left = reviewRows();
  check(left.length === 2, `撤销后审阅下拉剩 2 条（${left.length}）`);
  fronts.撤销 = front();
  n = mark();
  drive("key", "esc");
  await until(after(n, "review", (p) => !p.open), "Esc 收起审阅下拉");
  pass("Esc 收起审阅下拉");
  await sleep(500);
  fronts.收起后 = front();
  console.log("   前台是不是夹具", JSON.stringify(fronts));
  check(fronts.收起后, "收起审阅下拉后前台还是（或回到）夹具");

  // ---- 九：批注 Mark 自己的项目面板：冻结的截图里是面板本身，不是它后面的窗口；记下 Mark 的真实进程号 ----
  const axBox = (id) => {
    const l = drive("ax").split("\n").find((x) => x.startsWith(`DRIVE ax ${id} `));
    if (!l) return null;
    const [cx, cy, w, h] = l.split(" ").slice(3, 7).map(Number);
    return { x: cx - w / 2, y: cy - h / 2, w, h };
  };
  n = mark();
  drive("hoverid", "pick");
  await until(() => drive("ax").includes("DRIVE ax history "), "悬停把手后露出「历史」", 3000);
  drive("press", "history");
  const panel = await until(() => axBox("library"), "项目面板打开", 4000);
  await sleep(600);
  drive("press", "probe-keep");
  await until(after(n, "picking", (p) => p.on), "像按快捷键那样开始拾取，面板留着");
  check(!!axBox("library"), "开始拾取后项目面板还在");
  n = mark();
  drive("click", panel.x + panel.w / 2, panel.y + panel.h - 40);
  const own = await until(after(n, "draft", (p) => p.open), "点面板后出现输入框", 6000);
  check(own.target === "Mark", `选中的是 Mark 自己的界面（${own.target}）`);
  drive("type", "面板ok");
  await until(() => last("say")?.text === "面板ok", "打的字进了输入框");
  drive("key", "return");
  const selfSaved = await until(after(n, "saved", (p) => p.item.say === "面板ok" && p.item.overview), "记下并切图", 10000);
  check(selfSaved.item.intent === "change-software", "记为改 Mark 本身");
  check(selfSaved.item.target.app.pid > 0, `记下 Mark 的真实进程号（${selfSaved.item.target.app.pid}）`);
  check(!!selfSaved.item.point || selfSaved.item.target.chain[0].frame.w < panel.w * 0.9, "选中整块面板时另记点下处");
  drive("key", "esc");
  await until(after(n, "picking", (p) => !p.on), "Esc 退出拾取");
  await sleep(600);
  // 屏上的面板（拾取已退，没有罩子）与冻结的全貌图比：应是同一块
  const panelWin = selfSaved.item.target.window.frame;
  screenshot("s9-panel", panelWin);
  // 那扇窗口的底图（没画编号框的全貌）
  const contextPath = `${selfSaved.path}/shots/window-${selfSaved.item.overview.k}.png`;
  await until(() => fs.existsSync(contextPath), "面板的底图写好", 10000);
  const same = stat(drive("compare", contextPath, `${OUT}/s9-panel.png`)).diff;
  check(same < 30, `全貌图里是面板本身，不是它后面的窗口（平均差 ${same}）`);
  // 截到的是面板后面的东西（可能是用户的窗口）：两张图都不留
  if (same >= 30) {
    for (const f of [...selfSaved.item.shots, `shots/window-${selfSaved.item.overview.k}.png`, `shots/overview-${selfSaved.item.overview.k}.png`])
      fs.rmSync(`${selfSaved.path}/${f}`, { force: true });
    fs.rmSync(`${OUT}/s9-panel.png`, { force: true });
  }
  drive("press", "history");

  // ---- 十：拍改后图。夹具「改过了」（大字换了、窗口挪了 40×30），在面板上点「拍改后图」：
  // 区域那条的改后图是挪过之后的同一块、字是新的；再把夹具的标题改掉拍一次：每条写明没找到窗口 ----
  // （不关夹具：关了前台就成了用户的应用，驱动不再发事件）
  await sleep(400);
  process.kill(fixture, "SIGUSR1");
  await until(() => lines(`${OUT}/fixture.log`).some((l) => l === "FIXTURE changed"), "夹具改过了");
  await sleep(400);
  const [mx, my] = drive("bounds").split("\n")[0].split(" ").slice(2).map(Number);
  check(mx === bx + 40 && my === by + 30, `夹具窗口挪了 40×30（${mx - bx}, ${my - by}）`);
  n = mark();
  drive("hoverid", "pick");
  await until(() => drive("ax").includes("DRIVE ax history "), "悬停把手后露出「历史」", 3000);
  drive("press", "history");
  await until(() => axBox("reshoot"), "面板上有「拍改后图」", 4000);
  drive("press", "reshoot");
  await until(after(n, "toast", (p) => /^改后图/.test(p.text ?? "")), "拍完提示", 20000);
  const shotsOf = since(n, "reshoot");
  console.log("   拍改后图", JSON.stringify(shotsOf.map((p) => ({ title: p.title, found: p.found, pixels: p.pixels }))));
  const areaShot = shotsOf.find((p) => p.dest.endsWith(`${saved.item.n.toString().padStart(3, "0")}-after.png`));
  check(areaShot?.found === true, "区域那条按标题找回了夹具窗口");
  const beforePath = `${saved.path}/${saved.item.shots[0]}`;
  const afterPath = areaShot?.dest ?? "";
  const [bi, ai] = [drive("inspect", beforePath), drive("inspect", afterPath)];
  console.log("   改前", bi.split("\n")[0], "\n   改后", ai.split("\n")[0]);
  const [bw2, bh2] = bi.split(" ").slice(2, 4).map(Number);
  const [aw2, ah2] = ai.split(" ").slice(2, 4).map(Number);
  check(bw2 === aw2 && bh2 === ah2, `改后图与改前图一样大（${aw2}×${ah2}）`);
  check(stat(ai).teal > 0.3 && stat(ai).white > 0.01, "改后图是夹具的白字青底（找回的是夹具窗口那一块）");
  const changed = stat(drive("compare", beforePath, afterPath)).diff;
  check(changed > 2, `改后图与改前图不一样（字换了，平均差 ${changed}）`);
  await sleep(600);
  const reshootBox = axBox("reshoot");
  const pair = [axBox(`before-${saved.item.n}`), axBox(`after-${saved.item.n}`)];
  check(pair.every(Boolean) && Math.abs(pair[0].y - pair[1].y) < 2 && pair[0].x < pair[1].x, "面板里改前改后并排");
  if (reshootBox) screenshot("s10-panel", grow(axBox("library") ?? reshootBox, 4));
  // 屏上挪过之后的那一块（关掉面板再截，免得面板挡着）与改后图比：应是同一块
  drive("key", "esc");
  await sleep(600);
  const moved = { x: area.rect.x + 40, y: area.rect.y + 30, w: area.rect.w, h: area.rect.h };
  screenshot("s10-moved", moved);
  const sameBlock = stat(drive("compare", afterPath, `${OUT}/s10-moved.png`)).diff;
  check(sameBlock < 30, `改后图就是挪过之后屏上的那一块（平均差 ${sameBlock}）`);
  // 标题变了（夹具的「慢识字」开关在标题后加字）再拍：每条写明没找到窗口
  drive("click", SLOW.x + 40, SLOW.y + 30);
  await until(() => lines(`${OUT}/fixture.log`).filter((l) => l.startsWith("FIXTURE title")).at(-1)?.includes("慢识字"), "夹具标题变了");
  n = mark();
  drive("hoverid", "pick");
  await until(() => drive("ax").includes("DRIVE ax history "), "悬停把手后露出「历史」", 3000);
  drive("press", "history");
  await until(() => axBox("reshoot"), "面板上有「拍改后图」", 4000);
  drive("press", "reshoot");
  await until(after(n, "toast", (p) => /^改后图/.test(p.text ?? "")), "拍完提示（标题变了）", 20000);
  const gone = since(n, "reshoot").filter((p) => p.title === "Mark 验收夹具");
  check(gone.length > 0 && gone.every((p) => !p.found), `标题变了：${gone.length} 条都找不回窗口`);
  await sleep(600);
  check(!!axBox(`after-missing-${saved.item.n}`), "面板里那条写明改后图没拍成");
  if (axBox(`after-missing-${saved.item.n}`)) screenshot("s10-missing", grow(axBox("library") ?? axBox(`after-missing-${saved.item.n}`), 4));
  drive("key", "esc");
  await sleep(500);
  // 夹具标题改回来（再点一次挪过之后的「慢识字」），之后的步骤都按挪过的位置点
  D = { x: 40, y: 30 };
  drive("click", SLOW.x + D.x, SLOW.y + D.y);
  await until(() => lines(`${OUT}/fixture.log`).filter((l) => l.startsWith("FIXTURE title")).at(-1)?.includes("慢识字") === false, "夹具标题改回来");
  const BTN = { x: BUTTON.x + D.x, y: BUTTON.y + D.y };
  const LEFT_KEY = { x: bx + 490 + D.x, y: by + 28 + 240 + D.y }; // 「左键」
  const FIELD = { x: bx + 260 + D.x, y: by + 28 + 326 + D.y }; // 文本框

  // ---- 十一：⇧ 单击合成一条。点按钮，再按着 ⇧ 点「左键」：草稿里是两个元素，写字回车记成一条 ----
  await restart("再开始拾取（合成一条）");
  n = mark();
  drive("click", BTN.x, BTN.y);
  await until(after(n, "draft", (p) => p.open && p.kind === "element"), "点按钮选中");
  drive("shiftclick", LEFT_KEY.x, LEFT_KEY.y);
  const group = await until(after(n, "draft", (p) => p.open && p.parts === 2), "⇧ 单击后草稿里有两个元素");
  check(group.rect.w > 300, `合成一条的范围包住两个元素（${JSON.stringify(group.rect)}）`);
  await sleep(400);
  screenshot("s11-group", grow(union(group.rect, group.composer), 24));
  drive("type", "两个都改成圆角");
  await until(() => last("say")?.text === "两个都改成圆角", "合成一条的字");
  drive("key", "return");
  const grouped = await until(after(n, "saved", (p) => p.item.say === "两个都改成圆角"), "合成一条记下", 10000);
  const labels = (grouped.item.targets ?? []).map((t) => t.chain[0]?.label);
  check(labels.length === 2, `记下的这条有两个元素（${labels.join("、")}）`);

  // ---- 十二：⌘ 拖动。从按钮拖到文本框：草稿带箭头（挪到哪、挪到谁上），空着回车也能记 ----
  await until(() => last("picking")?.on && !last("draft")?.open, "仍在拾取");
  n = mark();
  drive("cmddrag", BTN.x, BTN.y, FIELD.x, FIELD.y);
  const mv = await until(after(n, "draft", (p) => p.open && !!p.move), "⌘ 拖动后出现带箭头的草稿");
  check(Math.abs(mv.move.to.x - Math.round(FIELD.x)) <= 1 && Math.abs(mv.move.to.y - Math.round(FIELD.y)) <= 1, `箭头指到松手处（${JSON.stringify(mv.move.to)}）`);
  check(mv.target === "MarkFixture" && mv.kind === "element" && mv.rect.w < 260, `挪的是夹具里的按钮（${JSON.stringify(mv.rect)}）`);
  console.log("   挪到谁上面", mv.move.onto);
  await sleep(400);
  screenshot("s12-move", grow(union(union(mv.rect, mv.composer), { x: FIELD.x - 40, y: FIELD.y - 20, w: 80, h: 40 }), 24));
  drive("key", "return");
  const movedItem = await until(after(n, "saved", (p) => !!p.item.moveTo), "空着回车记下挪动", 10000);
  check(movedItem.item.say === "把它挪到箭头指的地方", `空着回车写上默认的话（${movedItem.item.say}）`);
  drive("key", "esc");
  await until(after(n, "picking", (p) => !p.on), "Esc 退出拾取");

  // ---- 十三：按住说话。指针停在按钮上，单独按住 ⌃ 约 0.9 秒再松开：先选中按钮，听到的字进输入框，回车记下 ----
  // （听写用替身给固定一句，不开麦克风；键是真的：系统的修饰键状态）
  await restart("再开始拾取（按住说话）");
  drive("move", BTN.x - 30, BTN.y, "wait", 120, "move", BTN.x, BTN.y);
  await sleep(300);
  n = mark();
  drive("ctrl", "down", "wait", 900, "ctrl", "up");
  await until(after(n, "stopListening"), "松开 ⌃ 停止听写");
  check(since(n, "pushKey").some((p) => p.held && p.alone), "读到 ⌃ 单独按住");
  check(since(n, "listen").length === 1, "按住一次只开始听一次");
  check(since(n, "talk").some((p) => p.listening), "输入框上方显示正在听");
  const spoken = await until(() => (last("say")?.text === "把按钮改成蓝色" ? last("say") : null), "听到的字进了输入框");
  check(!!spoken && last("draft")?.kind === "element", "没有草稿时先选中指针下的按钮再听");
  drive("key", "return");
  await until(after(n, "saved", (p) => p.item.say === "把按钮改成蓝色"), "说的那句记下", 10000);
  pass("说的那句记下");
  drive("key", "esc");
  await until(after(n, "picking", (p) => !p.on), "Esc 退出拾取");
  await sleep(400);

  // ---- 十四：拖把手。连拍只画夹具与验收用的 Mark（别的应用不进图）：
  // 从展开的把手起拖按弹簧收起；横着越过展开朝向的分界只跳一次（分界上抖不再跳），外框始终跟手；
  // 拖近右边、下边、右下角被吸过去变细条；在角上松手，落成角上的细条 ----
  drive("hoverid", "pick");
  await until(() => {
    const h = axBox("handle");
    return h && h.w > 200 && axBox("grip");
  }, "悬停后把手展开", 3000);
  const grip = axBox("grip");
  const G = { x: Math.round(grip.x + grip.w / 2), y: Math.round(grip.y + grip.h / 2) };
  const P1 = { x: G.x + 8, y: G.y + 40 };
  n = mark();
  dragging = P1;
  drive("down", G.x, G.y, "dragto", G.x + 4, G.y + 20, "dragto", P1.x, P1.y, "frames", G.x - 40, G.y - 40, 340, 160, 10, `${OUT}/s14-fold`);
  await until(() => since(n, "ghost").some((g) => g.fold === undefined || g.fold >= 1), "影子收起", 3000);
  const folds = since(n, "ghost").map((g) => g.fold).filter((f) => f !== undefined && f > 0.02 && f < 0.98);
  check(folds.length >= 3, `收起有中间态（${folds.length} 个：${folds.slice(0, 6).map((f) => f.toFixed(2)).join(" ")}…）`);
  const g1 = last("ghost");
  const grab = { x: P1.x - g1.x, y: P1.y - g1.y };
  console.log("   指针在影子里的位置", grab, "影子", g1.w, "×", g1.h, g1.side);
  // 影子的左上角放到 (x, y) 时指针该在哪
  const ptr = (x, y) => [Math.round(x + grab.x), Math.round(y + grab.y)];
  const glide = (from, to, steps) => {
    const out = [];
    for (let i = 1; i <= steps; i++) out.push("dragto", ...ptr(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps), "wait", 16);
    return out;
  };
  const desk = last("screens").list[0].visible;
  const right = desk.x + desk.w,
    bottom = desk.y + desk.h;
  const Y = 420;
  const cross = right - 12 - 255; // 影子左上角过了它，右边放不下展开（OPEN.w 255，边距 12），展开朝左
  const from = { x: g1.x, y: g1.y };
  const near = { x: cross - 30, y: Y };
  const over = { x: cross + 40, y: Y };
  const n2 = mark();
  const sent = [];
  const plan = [
    ...glide(from, { x: from.x, y: Y }, 16),
    ...glide({ x: from.x, y: Y }, near, 24),
    "wait",
    300,
    ...glide(near, over, 3),
    "frames",
    cross - 80,
    Y - 40,
    260,
    g1.h + 80,
    12,
    `${OUT}/s14-hop`,
  ];
  // 分界附近来回抖（±10pt，不越过回到朝右要多空出的那段）
  let s2 = 11;
  const jig = () => ((s2 = (s2 * 48271) % 2147483647) / 2147483647) * 20 - 10;
  for (let i = 0; i < 12; i++) plan.push("dragto", ...ptr(cross + 6 + jig(), Y), "wait", 24);
  const edgeR = { x: right - g1.w - 12, y: Y };
  const edgeB = { x: cross + 10, y: bottom - g1.h - 12 };
  const corner = { x: right - g1.w - 12, y: bottom - g1.h - 12 };
  plan.push(...glide({ x: cross + 6, y: Y }, edgeR, 10), "wait", 200, "frames", right - 170, Y - 40, 170, g1.h + 80, 2, `${OUT}/s14-right`);
  plan.push(...glide(edgeR, edgeB, 16), "wait", 200, "frames", edgeB.x - 60, bottom - 120, 200, 120, 2, `${OUT}/s14-bottom`);
  plan.push(...glide(edgeB, corner, 10), "wait", 200, "frames", right - 200, bottom - 120, 200, 120, 2, `${OUT}/s14-corner`);
  for (let i = 0; i < plan.length; i++) if (plan[i] === "dragto") sent.push({ x: plan[i + 1], y: plan[i + 2] });
  plan.push("up", ...ptr(corner.x, corner.y));
  drive(...plan);
  dragging = null;
  const ghosts = since(n2, "ghost");
  // 越过分界那段（被吸之前）：朝向只换一次；没被吸时外框的位置就是指针减去按下时的偏移（零误差）
  const firstPull = ghosts.findIndex((g) => g.pull);
  const free = (firstPull < 0 ? ghosts : ghosts.slice(0, firstPull)).filter((g) => g.fold === undefined);
  const sides = free.map((g) => g.side).filter((s, i, a) => i === 0 || s !== a[i - 1]);
  check(sides.join(">") === "right>left", `横着越过分界只换一次朝向（${sides.join(" > ")}）`);
  const errs = free.map((g) => Math.min(...sent.map((p) => Math.hypot(g.x + grab.x - p.x, g.y + grab.y - p.y))));
  const worst = Math.max(...errs);
  check(worst < 0.5, `没被吸时影子外框跟手（${free.length} 帧，最大偏差 ${worst.toFixed(2)}pt）`);
  const pulls = ghosts.filter((g) => g.pull);
  check(pulls.some((g) => g.pull.edge === "right" && !g.pull.corner && g.pull.e > 0.2 && g.pull.e < 0.99), "拖近右边被吸过去一部分");
  check(pulls.some((g) => g.pull.edge === "bottom" && !g.pull.corner && g.pull.e > 0.2), "拖近下边被吸过去");
  check(pulls.some((g) => g.pull.corner), "拖近右下角在角上被吸");
  const land = await until(after(n2, "landing"), "松手后落定", 3000);
  console.log("   落定", JSON.stringify(land.to));
  check(!!land.to.edge && !!land.to.corner, `在角上松手落成角上的细条（${land.to.edge} / ${land.to.corner}）`);
  await sleep(900);
  drive("frames", right - 200, bottom - 120, 200, 120, 1, `${OUT}/s14-tab`);
  const tab = axBox("tab");
  check(!!tab && Math.abs(tab.x + tab.w - right) < 2 && Math.abs(tab.y + tab.h - bottom) < 2, `细条贴在右下角（${JSON.stringify(tab)}）`);
  check(keysToFixture() === keys0, "整个过程没有按键漏给夹具");
  }

  // ---- 十八：截图与钉图（--snip）。点把手上的「截图」，在夹具窗口里框一块；开形状的二级菜单（拍下工具条与菜单）换椭圆与蓝色，
  // 画椭圆、弯箭头、一块马赛克，复制（读回剪贴板核对像素，马赛克一格里一个颜色）；
  // 再截一次钉在屏上：1:1、滚轮绕指针放大、⌥ 滚轮变淡、拖动挪、连拍看一眼、双击关；再钉一张，钉完就拿着键盘，Esc 关；
  // 再截一次点「批注」：输入框挨着选区、带截下的图，空着回车记成「见图」，图在这条的 shots 里 ----
  if (snipOnly) {
    if (last("picking")?.on) {
      drive("key", "esc");
      await until(() => !last("picking")?.on, "先退出启动时自动开始的拾取");
    }
    const snipNow = async (what) => {
      const k = mark();
      if (!drive("ax").includes("DRIVE ax snip ")) {
        drive("hoverid", "pick");
        await until(() => drive("ax").includes("DRIVE ax snip "), "悬停把手后露出「截图」", 3000);
      }
      drive("press", "snip");
      await until(after(k, "snip", (p) => p.on && p.snap), what, 8000);
    };
    const near = (a, b, d = 1.5) => Math.abs(a.x - b.x) <= d && Math.abs(a.y - b.y) <= d && Math.abs(a.w - b.w) <= d && Math.abs(a.h - b.h) <= d;
    // 夹具窗口里的一块：工具条（约 550pt 宽）与二级菜单落在它下方、也在夹具窗口里，过程截图只截夹具窗口这一块
    const R = { x: bx + 150, y: by + 60, w: 720, h: 260 };
    // 屏上夹具的青（系统截屏取夹具里一小块，换成 sRGB）：导出的图要与它一样
    screenshot("s19-teal", { x: R.x + R.w - 30, y: R.y + 4, w: 20, h: 20 });
    const screenTone = stat(drive("pixel", `${OUT}/s19-teal.png`, 10, 10));
    console.log("屏上夹具的青", screenTone);
    await snipNow("截下这块屏");
    check(front(), "截图时前台仍是夹具");
    const snapped = last("snapScreen");
    check(!!snapped && snapped.scale >= 1, `截下整块屏（${JSON.stringify(snapped?.frame)}，${snapped?.scale} 倍）`);
    drive("drag", R.x, R.y, R.x + R.w, R.y + R.h);
    await until(() => last("snip")?.sel && near(last("snip").sel, R), "框出夹具里的一块", 3000);
    pass(`框出 ${JSON.stringify(last("snip").sel)}`);
    const axOf = (id) => {
      const l = drive("ax").split("\n").find((x) => x.startsWith(`DRIVE ax ${id} `));
      if (!l) return null;
      const [cx, cy, w, h] = l.split(" ").slice(3, 7).map(Number);
      return { x: cx - w / 2, y: cy - h / 2, w, h };
    };
    // 工具条：拿起箭头（露出颜色小点），拍一张；再开形状的二级菜单，拍工具条与菜单
    drive("press", "snip-arrow");
    await until(() => last("snip")?.tool === "arrow", "拿起箭头", 3000);
    await sleep(400);
    const bar = axOf("snip-bar");
    check(!!bar && bar.w < 600, `工具条 ${bar && Math.round(bar.w)}pt 宽（以前 710pt）`);
    drive("frames", bar.x - 16, bar.y - 12, bar.w + 32, bar.h + 24, 1, `${OUT}/s22-bar`);
    drive("press", "snip-shape-more");
    await until(() => last("snip")?.menu === "shape", "开形状的二级菜单", 3000);
    await sleep(500);
    const menuBox = axOf("snip-menu");
    check(!!menuBox && menuBox.y >= bar.y + bar.h, `二级菜单浮在工具条下方（${JSON.stringify(menuBox)}）`);
    const both = { x: Math.min(bar.x, menuBox.x) - 16, y: bar.y - 12, w: Math.max(bar.x + bar.w, menuBox.x + menuBox.w) - Math.min(bar.x, menuBox.x) + 32, h: menuBox.y + menuBox.h - bar.y + 24 };
    drive("frames", both.x, both.y, both.w, both.h, 1, `${OUT}/s23-menu`);
    if (pickerOnly) {
      // 自选颜色：点「自选」开取色器，拍下工具条与菜单；Esc 一层层退（取色器、菜单、截图），不复制
      drive("press", "snip-custom");
      await sleep(600);
      const tall = axOf("snip-menu");
      check(!!axOf("snip-picker") && !!tall && tall.h > menuBox.h, `取色器开在菜单里（菜单 ${menuBox && Math.round(menuBox.h)} → ${tall && Math.round(tall.h)}pt 高）`);
      const pick = { x: Math.min(bar.x, tall.x) - 16, y: Math.min(bar.y, tall.y) - 12, w: Math.max(bar.x + bar.w, tall.x + tall.w) - Math.min(bar.x, tall.x) + 32 };
      pick.h = Math.max(bar.y + bar.h, tall.y + tall.h) - pick.y + 12;
      drive("frames", pick.x, pick.y, pick.w, pick.h, 1, `${OUT}/s24-picker`);
      drive("key", "esc");
      await sleep(300);
      check(!axOf("snip-picker") && !!axOf("snip-menu"), "Esc 先收取色器，菜单还在");
      drive("key", "esc");
      await sleep(300);
      drive("key", "esc");
      await until(() => !last("snip")?.on, "再按两次 Esc 退出截图", 3000);
      check(front(), "前台仍是夹具");
      throw PICKER_DONE;
    }
    drive("press", "snip-kind-ellipse");
    drive("press", "snip-color-6");
    drive("drag", R.x + 40, R.y + 40, R.x + 260, R.y + 150);
    await until(() => last("snip")?.menu === null && last("snip")?.shapes?.join(" ") === "ellipse", "点画面收起菜单、画了椭圆", 3000);
    drive("press", "snip-arrow-more");
    await until(() => last("snip")?.menu === "arrow", "开箭头的二级菜单", 3000);
    drive("press", "snip-kind-curve");
    drive("drag", R.x + R.w - 60, R.y + R.h - 40, R.x + 280, R.y + 160);
    // 马赛克：盖住选区左下一块
    const MZ = { x: R.x + 300, y: R.y + 170, w: 160, h: 70 };
    drive("press", "snip-mosaic");
    drive("drag", MZ.x, MZ.y, MZ.x + MZ.w, MZ.y + MZ.h);
    await until(() => last("snip")?.shapes?.join(" ") === "ellipse curve mosaic", "画了椭圆、弯箭头与马赛克", 3000);
    pass("画了椭圆、弯箭头与马赛克");
    drive("frames", win.x, win.y, win.w, win.h, 1, `${OUT}/s20-snip`);
    n = mark();
    drive("press", "snip-copy");
    const copied = await until(after(n, "copyPng"), "复制", 8000);
    const written = since(n, "writePng")[0];
    const px = { w: Math.round(R.w * snapped.scale), h: Math.round(R.h * snapped.scale) };
    check(!!written && Math.abs(written.pixels.w - px.w) <= 2 && Math.abs(written.pixels.h - px.h) <= 2, `导出按原分辨率（${JSON.stringify(written?.pixels)}，应为 ${JSON.stringify(px)}）`);
    check(!!copied.pasteboard && copied.pasteboard.w === written.pixels.w && copied.pasteboard.h === written.pixels.h, `剪贴板里正是这张（${JSON.stringify(copied.pasteboard)}）`);
    // 截下的整屏（只取夹具里那一点的颜色，不留图）：颜色在系统层就偏了，还是导出时才偏
    const frozenTone = stat(drive("pixel", `${snapped.dir}/screen-1.png`, Math.round((R.x + R.w - 10) * snapped.scale), Math.round((R.y + 10) * snapped.scale)));
    console.log("截下的整屏里夹具的青", frozenTone);
    const look = stat(drive("inspect", written.copy));
    check(look.teal > 0.3, `导出的图是夹具那块（青色 ${look.teal}）`);
    check(look.red > 200, `导出的图上有朱红标注（${look.red} 点）`);
    // 颜色：截图层上看到的与屏上一样（同一套取法：系统截屏与连拍都换成 sRGB 比），导出的与截下的一样（同一张图的数值）。
    // 选区右上角那点没有标注
    const close = (a, b, d) => ["r", "g", "b"].every((k) => Math.abs(a[k] - b[k]) <= d);
    const shown = stat(drive("pixel", `${OUT}/s20-snip-00.png`, Math.round((R.x + R.w - 20 - win.x) * snapped.scale), Math.round((R.y + 14 - win.y) * snapped.scale)));
    check(close(shown, screenTone, 4), `截图层上的颜色与屏上一样（${shown.r}, ${shown.g}, ${shown.b}；屏上 ${screenTone.r}, ${screenTone.g}, ${screenTone.b}）`);
    const tone = stat(drive("pixel", written.copy, px.w - 20, 20));
    check(close(tone, frozenTone, 2), `导出的颜色与截下的一样（${tone.r}, ${tone.g}, ${tone.b}）`);
    // 马赛克成块：一格（默认 9pt，按全局对齐）里两点一样；相邻几格不全一样（不是一整块糊）
    const CELL = 9;
    const at = (gx, gy) => stat(drive("pixel", written.copy, Math.round((gx - R.x) * snapped.scale), Math.round((gy - R.y) * snapped.scale)));
    const c0 = { x: Math.ceil(MZ.x / CELL) * CELL + CELL, y: Math.ceil(MZ.y / CELL) * CELL + CELL };
    let same = 0, cells = [];
    for (let i = 0; i < 6; i++) {
      const cx = c0.x + i * CELL;
      const a = at(cx + 2, c0.y + 2), b = at(cx + 6, c0.y + 6);
      if (close(a, b, 3)) same++;
      cells.push(a);
    }
    check(same === 6, `马赛克一格里一个颜色（6 格里 ${same} 格两点一样）`);
    const distinct = new Set(cells.map((c) => `${c.r},${c.g},${c.b}`)).size;
    console.log(`马赛克相邻 6 格有 ${distinct} 种颜色`);
    await until(() => !last("snip")?.on, "复制后截图层收起", 3000);
    check(drive("overlay").includes("down"), "截图层不在了");

    // 钉在屏上
    await snipNow("再截一次");
    drive("drag", R.x, R.y, R.x + R.w, R.y + R.h);
    await until(() => last("snip")?.sel && near(last("snip").sel, R), "再框同一块", 3000);
    // 各工具记着上次的样式：形状还是椭圆
    drive("press", "snip-shape");
    drive("drag", R.x + 40, R.y + 40, R.x + 200, R.y + 120);
    await until(() => last("snip")?.shapes?.join(" ") === "ellipse", "再截一次，形状还是椭圆", 3000);
    pass("再截一次，形状还记得是椭圆");
    n = mark();
    drive("press", "snip-pin");
    const pinned = await until(after(n, "pins", (p) => p.list.length === 1), "钉在屏上", 8000);
    const pin = pinned.list[0];
    check(near(pin.rect, R), `1:1 钉在原处（${JSON.stringify(pin.rect)}）`);
    // 钉完就拿着键盘：系统层真把这张钉图的窗定为键盘窗口（不只是界面记着）
    await until(after(n, "takeKeyboard", (p) => p.key && near(p.frame, pin.rect)), "钉完就拿着键盘", 3000);
    pass("钉完就拿着键盘");
    const axPin = () => drive("ax").split("\n").find((l) => l.startsWith(`DRIVE ax ${pin.id} `));
    check(!!axPin(), "钉图是 Mark 的一扇窗");
    const C = { x: R.x + 200, y: R.y + 100 }; // 钉图里的一点（图上 200, 100）
    n = mark();
    drive("scroll", C.x, C.y, -240);
    const zoomed = await until(after(n, "pins", (p) => p.list[0]?.zoom !== 1), "滚轮缩放", 3000);
    const z = last("pins").list[0];
    const ix = (C.x - z.at.x) / z.zoom,
      iy = (C.y - z.at.y) / z.zoom;
    check(Math.abs(ix - 200) <= 3 && Math.abs(iy - 100) <= 3, `绕指针缩放到 ${Math.round(z.zoom * 100)}%：指针下仍是图上 (${ix.toFixed(1)}, ${iy.toFixed(1)})`);
    check(!!zoomed, "缩放了");
    n = mark();
    drive("scroll", C.x, C.y, -120, "alt");
    await until(after(n, "pins", (p) => p.list[0]?.opacity < 1), "⌥ 滚轮变淡", 3000);
    pass(`⌥ 滚轮变淡到 ${Math.round(last("pins").list[0].opacity * 100)}%`);
    const before = last("pins").list[0];
    drive("drag", C.x, C.y, C.x + 80, C.y + 50);
    await until(() => {
      const p = last("pins")?.list[0];
      return p && Math.abs(p.at.x - before.at.x - 80) <= 3 && Math.abs(p.at.y - before.at.y - 50) <= 3;
    }, "拖动挪 80×50", 3000);
    const moved = last("pins").list[0];
    pass(`拖动挪了 (${Math.round(moved.at.x - before.at.x)}, ${Math.round(moved.at.y - before.at.y)})`);
    const box = grow(moved.rect, 24);
    drive("frames", box.x, box.y, box.w, box.h, 1, `${OUT}/s21-pin`);
    const mid = { x: moved.rect.x + moved.rect.w / 2, y: moved.rect.y + moved.rect.h / 2 };
    drive("dclick", mid.x, mid.y);
    await until(() => last("pins")?.list.length === 0, "双击关掉", 3000);
    await sleep(300);
    check(!axPin(), "双击关掉，窗也没了");

    // 再钉一张：钉完拿着键盘，Esc 关
    await snipNow("第三次截图");
    drive("drag", R.x + 100, R.y + 50, R.x + 400, R.y + 200);
    await until(() => last("snip")?.sel?.w > 200, "框一块", 3000);
    n = mark();
    drive("press", "snip-pin");
    const second = await until(after(n, "pins", (p) => p.list.length === 1 && p.focused === p.list[0].id), "钉上第二张", 8000);
    await until(after(n, "takeKeyboard", (p) => p.key && near(p.frame, second.list[0].rect)), "第二张钉完拿着键盘", 3000);
    drive("key", "esc");
    await until(() => last("pins")?.list.length === 0, "Esc 关掉钉图", 3000);
    pass(`Esc 关掉 ${second.list[0].id}`);

    // 批注这张图：再框同一块、画一个椭圆，点「批注」：截图层收起，输入框挨着选区、带截下的图（拍下）；
    // 不写字回车也记下（见图），图存成这条的 NNN-crop.png（是夹具那块），记下后退出拾取
    await snipNow("第四次截图");
    drive("drag", R.x, R.y, R.x + R.w, R.y + R.h);
    await until(() => last("snip")?.sel && near(last("snip").sel, R), "再框同一块（批注）", 3000);
    drive("press", "snip-shape");
    drive("drag", R.x + 40, R.y + 40, R.x + 260, R.y + 150);
    await until(() => last("snip")?.shapes?.length === 1, "画一个椭圆（批注）", 3000);
    n = mark();
    drive("press", "snip-mark");
    const marked = await until(after(n, "draft", (p) => p.open), "点「批注」后出现输入框", 8000);
    check(marked.kind === "area" && near(marked.rect, R), `批注的是这块区域（${JSON.stringify(marked.rect)}）`);
    check(marked.window?.title === "Mark 验收夹具", `目标窗口是夹具（${marked.window?.title}）`);
    check(!!beside(marked.composer, marked.rect), `输入框挨着选区（${beside(marked.composer, marked.rect)}）`);
    await until(() => !last("snip")?.on, "点「批注」后截图层收起", 3000);
    await until(after(n, "takeKeyboard", (p) => p.key), "输入框出现时要键盘", 3000);
    pass("输入框拿着键盘");
    await sleep(700);
    screenshot("s24-snip-composer", grow(union(R, marked.composer), 24));
    drive("key", "return");
    const kept = await until(after(n, "saved", (p) => p.item.say === "见图" && p.item.shots.some((x) => x.endsWith("-crop.png"))), "回车记下（见图），图在这条的 shots 里", 10000);
    pass(`记下第 ${kept.item.n} 条：见图，${kept.item.shots.join(" ")}`);
    check(/夹具/.test(kept.item.place ?? ""), `位置说明：${kept.item.place}`);
    const keptLook = stat(drive("inspect", `${kept.path}/${kept.item.shots.find((x) => x.endsWith("-crop.png"))}`));
    check(keptLook.teal > 0.3, `存下的图是夹具那块（青色 ${keptLook.teal}）`);
    await until(() => !last("picking")?.on && !last("draft")?.open, "记下后退出拾取", 3000);
    pass("记下后输入框收起、退出拾取");
    check(front(), "整个过程前台仍是夹具");
    check(keysToFixture() === keys0, "整个过程没有按键漏给夹具");
  }

  if (!snipOnly) {
  // ---- 十五：看门狗（界面停摆一会儿）。界面线程忙 3 秒、不再报平安：系统层 1.5 秒后收起拾取层，键鼠回到夹具；
  // 忙完之后界面得知被救过，退出拾取，接着能用 ----
  const titled = () => lines(`${OUT}/fixture.log`).filter((l) => l.startsWith("FIXTURE title")).at(-1) ?? "";
  if (last("picking")?.on) {
    drive("key", "esc");
    await until(() => !last("picking")?.on, "先退出启动时自动开始的拾取");
  }
  await restart("再开始拾取（看门狗：界面停摆）");
  check(drive("overlay").includes("up"), "拾取层盖着屏幕");
  n = mark();
  const hungAt = Date.now();
  drive("key", "hangshort");
  await until(() => drive("overlay").includes("down"), "界面停摆后拾取层被收起", 5000);
  const freed = Date.now() - hungAt;
  check(freed < 3000, `界面停摆 ${freed}ms 后拾取层收起`);
  const keysBefore = keysToFixture();
  drive("click", SLOW.x + D.x, SLOW.y + D.y);
  await until(() => titled().includes("慢识字"), "停摆中点击到了夹具", 2000);
  pass(`停摆中点击到了夹具（停摆后 ${Date.now() - hungAt}ms）`);
  drive("key", "a");
  await until(() => keysToFixture() > keysBefore, "停摆中按键到了夹具", 2000);
  pass(`停摆中按键到了夹具（停摆后 ${Date.now() - hungAt}ms）`);
  check(!since(n, "hangOver").length, "以上都发生在界面线程还在忙的时候");
  await until(after(n, "rescued"), "界面忙完得知被救过", 10000);
  await until(after(n, "picking", (p) => !p.on), "被救后退出拾取", 3000);
  pass("界面忙完得知被救过，退出拾取");
  drive("click", SLOW.x + D.x, SLOW.y + D.y);
  await until(() => !titled().includes("慢识字"), "夹具标题改回来");
  await restart("被救之后照常开始拾取");
  check(drive("overlay").includes("up"), "被救之后拾取层照常盖上");

  // ---- 十六：看门狗（主线程卡住）。主线程堵 4 秒：看门狗记日志、退出进程，拾取层随之消失，键鼠回到夹具 ----
  const blockedAt = Date.now();
  drive("key", "block");
  await until(() => probe.exitCode !== null, "看门狗退出验收用的 Mark", 8000);
  const exited = Date.now() - blockedAt;
  check(probe.exitCode === 70, `看门狗退出进程（退出码 ${probe.exitCode}）`);
  check(exited < 4000, `主线程卡住 ${exited}ms 后进程退出`);
  check(drive("overlay").includes("down"), "拾取层随进程消失");
  check(lines(`${OUT}/probe.log`).some((l) => l.includes("mark-os watchdog:") && l.includes("退出进程")), "看门狗记了为什么退出");
  drive("click", SLOW.x + D.x, SLOW.y + D.y);
  await until(() => titled().includes("慢识字"), "退出后点击到了夹具", 2000);
  pass(`进程退出后点击到了夹具（卡住后 ${Date.now() - blockedAt}ms）`);
  drive("click", SLOW.x + D.x, SLOW.y + D.y);
  await until(() => !titled().includes("慢识字"), "夹具标题改回来");

  // ---- 十七：看门狗（界面一直不回来）。再启动一次，界面线程忙 6 秒：1.5 秒后收起拾取层、键鼠回到夹具；
  // 收起后 3 秒界面仍不报，退出进程 ----
  await launchProbe("a");
  n = mark();
  const deadAt = Date.now();
  drive("key", "hang");
  await until(() => drive("overlay").includes("down"), "界面停摆后拾取层被收起", 5000);
  check(Date.now() - deadAt < 3000, `界面停摆 ${Date.now() - deadAt}ms 后拾取层收起`);
  drive("click", SLOW.x + D.x, SLOW.y + D.y);
  await until(() => titled().includes("慢识字"), "停摆中点击到了夹具", 2000);
  pass("停摆中点击到了夹具");
  await until(() => probe.exitCode !== null, "界面一直不回来，看门狗退出进程", 8000);
  check(probe.exitCode === 70 && !since(n, "hangOver").length, `界面没忙完就退出了进程（退出码 ${probe.exitCode}，停摆后 ${Date.now() - deadAt}ms）`);
  drive("click", SLOW.x + D.x, SLOW.y + D.y);
  await until(() => !titled().includes("慢识字"), "夹具标题改回来");
  }
} catch (e) {
  if (e === PICKER_DONE) pass("取色器这一段跑完");
  else if (e instanceof Aborted) aborted = true;
  else fail(e instanceof Error ? e.message : String(e));
} finally {
  if (dragging) {
    try {
      execFileSync(`${OUT}/drive`, ["release", String(dragging.x), String(dragging.y)], { env });
    } catch {}
  }
  if (probe) probe.kill("SIGTERM");
  // 截图暂存里有截下的整块屏（可能有用户的画面）：跑完就删
  const snipDir = proof().find((p) => p.what === "snapScreen")?.dir;
  if (snipDir && snipDir.includes("/Caches/") && snipDir.endsWith("/snip")) fs.rmSync(snipDir, { recursive: true, force: true });
  if (fixture) {
    try {
      process.kill(fixture, "SIGTERM");
    } catch {}
  }
  await sleep(500);
}
if (aborted) {
  // 中止时截到的过程图可能有用户的画面：一并删掉
  for (const f of fs.readdirSync(OUT)) if (/^s\d.*\.png$/.test(f)) fs.rmSync(`${OUT}/${f}`);
  console.log("ABORTED: user input");
  process.exit(3);
}
console.log(failed ? `${failed} 项没通过` : "全部通过", "· 产物在", OUT);
process.exit(failed ? 1 : 0);
