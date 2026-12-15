/**
 * [INPUT]: 依赖 nsh/test、Preview.tsx 的一窗预览（preview.showcase）与替身数据。
 * [OUTPUT]: 生成 shots/ 下各状态的截图：收起的把手、悬停展开、按钮提示、拾取中（高亮与手势提示）、就地输入、已确认编号、
 *           框区域、文字开关开着、当前组、项目列表、贴边细条、审阅下拉（悬停一行）、没开辅助功能时的提醒、按住说话时的输入框、设置窗口（上半、快捷键的全局三组与截图里一组、滚到下面）、粘贴图片（输入框下的缩略图与看大图）、换粒度时小签上的层级、设置「关于」里有新版本。
 * [POS]: 视觉核对入口，只在真实窗口里有意义：nsh test shots.test.tsx --target macos。无头运行时直接跳过。
 *        真实窗口里每一步都是系统级的指针输入：这里只用指针，而且只点在 Mark 自己的预览窗口上；
 *        不按键、不打字（按键会落到别的应用）。预览窗口压在普通窗口之上，点击不会落到别人身上。
 *        真实窗口的指针只能从视图正中起手，所以「单击」用 1pt 的拖动代替（不到 4pt 不算拖），区域从屏幕正中框向右下。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
import { open, test, type App } from "nsh/test";

const DIR = "shots/";
const SURFACE = "surface-showcase";
// 在拾取层正中（假应用的「立即购买」）单击
const click = (app: App) => app.drag(SURFACE, { x: 1, y: 0 });
async function shot(app: App, name: string) {
  await app.wait(700); // 等弹簧与进入动效落定
  await app.window("showcase").screenshot(DIR + name + ".png");
}
// 输入框一出现就写好一句（不能打字：按键会落到别的应用），没写字的元素与区域记不下
async function showcase(storage: Record<string, string> = {}) {
  const app = await open("./Preview.tsx", { platform: "macos", storage: { "preview.showcase": "1", "preview.say": "按钮文案改成「开始试用」", ...storage } });
  await app.wait(300);
  return app;
}
// 无头时不画图：screenshot 拿不到内容就跳过整组
async function drawable(app: App) {
  try {
    return (await app.window("showcase").screenshot()).length > 0;
  } catch {
    return false;
  }
}

test("截图：把手", async () => {
  const app = await showcase();
  if (!(await drawable(app))) return;
  await shot(app, "1-idle");
  // 指针停在抓手上展开：抓手不出提示
  await app.hover("grip");
  await shot(app, "2-expanded");
  await app.hover("handoff");
  await shot(app, "3-tip");
});

test("截图：拾取流程", async () => {
  const app = await showcase();
  if (!(await drawable(app))) return;
  await app.press("pick");
  await app.hover(SURFACE);
  await shot(app, "4-picking");
  await click(app);
  await shot(app, "5-composer");
  await app.press("save");
  await shot(app, "6-confirmed");
  await app.drag(SURFACE, { x: 330, y: 250 });
  await shot(app, "7-area");
});

test("截图：文字开关", async () => {
  const app = await showcase();
  if (!(await drawable(app))) return;
  await app.hover("handle");
  await app.waitFor("textToggle");
  await app.press("textToggle");
  await shot(app, "8-text-on");
});

test("截图：项目", async () => {
  const app = await showcase();
  if (!(await drawable(app))) return;
  await app.hover("handle");
  await app.waitFor("history");
  await app.press("history");
  await shot(app, "9-folder");
  await app.press("back");
  await shot(app, "10-projects");
});

test("截图：贴边", async () => {
  const app = await showcase();
  if (!(await drawable(app))) return;
  // 水平拖到右边缘：路径贴着屏幕上沿，不经过屏幕中部别的窗口
  await app.drag("handle", { x: 700, y: 0 });
  await shot(app, "11-tab");
});

test("截图：审阅", async () => {
  // 当前组换成预置的「官网改版」（3 条），列表更像真实使用
  const app = await showcase({ "mark.current": "/Users/mark/Mark/官网改版" });
  if (!(await drawable(app))) return;
  await app.hover("grip");
  await app.waitFor("review");
  await app.press("review");
  await app.waitFor("review-row-2");
  await app.hover("review-row-2"); // 悬停一行：出改字与删除
  await shot(app, "12-review");
});

test("截图：按住说话", async () => {
  const app = await showcase({ "preview.talk": "listening" });
  if (!(await drawable(app))) return;
  await app.press("pick");
  await app.hover(SURFACE);
  await click(app);
  await shot(app, "14-talk");
});

test("截图：设置", async () => {
  // 麦克风与语音识别没开：权限一节露出「去开启」
  const app = await showcase({ "preview.settings": "1", "preview.permissions": JSON.stringify({ microphone: false, speech: false }) });
  if (!(await drawable(app))) return;
  await app.waitFor("settings-page");
  await shot(app, "15-settings");
  // 快捷键：先是三组全局的，再往下是截图里的工具键
  await app.scroll("settings-page", 150);
  await shot(app, "21-shortcuts");
  await app.scroll("settings-page", 400);
  await shot(app, "22-shortcuts-snip");
  // 一次拖动滚不到底：分几次滚到「关于」
  for (let i = 0; i < 6; i++) if (!(await app.scroll("settings-page", 400).then(() => true, () => false))) break;
  await shot(app, "16-settings-more");
});

test("截图：粘贴图片", async () => {
  // 替身不写图片文件：缩略图与大图是空底，看的是排布、#k、× 与看图的压暗层
  const app = await showcase({ "preview.say": "按钮改成这样", "preview.paste": "2" });
  if (!(await drawable(app))) return;
  await app.press("pick");
  await app.hover(SURFACE);
  await click(app);
  // 预览里已有第 1 条，这一条是第 2 条
  await app.waitFor("image-2-2");
  await app.hover("image-2-2");
  await shot(app, "17-attachments");
  await app.press("image-2-2");
  await app.waitFor("viewer");
  await shot(app, "18-viewer");
});

test("截图：换粒度", async () => {
  // 按不了 ↑：悬停一出现就变粗一级、之后每秒来回换，小签上一直露着「外一圈 › 这一圈 › 里一圈」
  const app = await showcase({ "preview.step": "1" });
  if (!(await drawable(app))) return;
  await app.press("pick");
  await app.hover(SURFACE);
  await app.waitFor("chip-crumb");
  await shot(app, "19-crumb");
});

test("截图：有新版本", async () => {
  // 更新源替身（不联网）：有 0.5.0，展开更新内容
  const update = { version: "0.5.0", notes: "粘贴的图片能点开看大图、能删；元素名小签只在有得换时写 ↑↓。" };
  const app = await showcase({ "preview.settings": "1", "preview.update": JSON.stringify(update) });
  if (!(await drawable(app))) return;
  await app.waitFor("settings-page");
  // 滚到底：到底后再滚会报错，接住即停；展开更新内容后再滚一次
  const toEnd = async () => {
    for (let i = 0; i < 6; i++) if (!(await app.scroll("settings-page", 300).then(() => true, () => false))) break;
  };
  await toEnd();
  await app.waitFor("settings-update");
  await app.press("settings-update-notes");
  await toEnd();
  await shot(app, "20-update");
});

test("截图：没有辅助功能", async () => {
  const app = await showcase({ "preview.noAccess": "1" });
  if (!(await drawable(app))) return;
  await app.press("pick");
  await app.hover(SURFACE);
  await shot(app, "13-no-access");
});
