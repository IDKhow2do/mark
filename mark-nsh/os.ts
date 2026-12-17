/**
 * [INPUT]: 不依赖任何模块。实现由同目录的 Rust crate os/ 提供（macOS 与 Windows 各一份，接口相同）。
 * [OUTPUT]: 提供 Mark 界面层与系统层之间的唯一接口：类型 Point、Rect、Element、Target、Shot、TextRead、
 *           Project、Item、Intent、MoveTo、After、Reshoot、Permissions、PermissionKind（四项授权）、TalkKey（⌃ 或 fn）、PushKey、Heard、Keep、Kept、Overview、OverviewMark，MarkOS（读屏、截图、识字、剪贴板图片、权限、项目文件夹、源码目录、按住说话的键与听到的字），
 *           Snap（截图截下的一整块屏），以及 MarkOSAsync（耗时操作的后台版本，另有拿键盘、选中即冻结截图、框内元素、开始与停止听写、拍改后图、更新前核对签名、截图与钉图的取屏、落盘、复制与另存为）。真实实现见 os.native.ts。
 * [POS]: mark-nsh 的系统边界。界面（App / Overlay / Handle / Library）只经它碰系统；测试用 os.mock.ts 替身。
 *        改这里 = 改两边，先改接口、再改实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

// ---- 坐标：全局逻辑点（pt），原点为主屏左上角，y 向下。Windows 上同样换算成这一套 ----
export type Point = { x: number; y: number };
export type Rect = Point & { w: number; h: number };

// 屏幕上的一个界面元素。role 用各系统原名（macOS AXRole / Windows ControlType），不硬翻译
export type Element = {
  role: string;
  label?: string; // 标题、名称、说明里最像「它叫什么」的那个
  value?: string; // 文本框等的当前值，截断到 200 字
  identifier?: string; // AXIdentifier / AutomationId；有就是最稳的定位
  domId?: string; // 网页元素的 DOM id（AXDOMIdentifier）
  domClasses?: string[]; // 网页元素的 class（AXDOMClassList，至多 8 个）
  frame: Rect;
  // 仅当元素属于 Mark 自己的界面：组件名（稳定），开发版另带源码位置「文件:行」。由界面层填，系统层不填
  component?: string;
  source?: string;
};

export type Target = {
  // bundle：macOS Bundle ID / Windows 可执行文件名。name 是用户认得的名字：进程名是通用宿主（nsh-macos-host、electron…）时
  // 改用包的显示名或窗口标题，原进程名留在 process
  app?: { name: string; pid: number; bundle?: string; process?: string };
  window?: { title?: string; frame: Rect };
  display: { id: string; frame: Rect; scale: number };
  // 从点下的最深元素起，逐级往上直到窗口；chain[0] 最深。界面可在链上上下挑选粒度
  chain: Element[];
};

export type Shot = { path: string; pixels: { w: number; h: number } };
// 截图截下的一整块屏：覆盖的全局范围、每 pt 几个像素、原分辨率的图与缩小的打码底图（绝对路径的 PNG），打码底图每 pt 几个像素
export type Snap = { frame: Rect; scale: number; image: string; blur: string; blurScale: number };
// 确认时从冻结的整屏写图。context 为窗口范围（底图与全貌图都切它，1× 逻辑点、长边 ≤ 1568）。bases 为这扇窗口已有的底图，
// 拿这次的画面挨个比，对上就沿用（Kept.base 为下标）；都对不上（换了页面）就把画面写成 baseDest，另起一张概览。
// contextDest 为这条自己的全貌图（画上 marks：与概览图上这一条的框、圈、箭头与编号牌一样），只在没给底图或对上的那张 crowded 时写；
// cropDest 为细节图（原分辨率、长边 ≤ 1024），不给就不写，切出来一片纯色时改切周围一块并画上框。路径都是绝对路径的 .png
export type Base = { path: string; crowded: boolean };
export type Keep = {
  crop: Rect;
  context: Rect;
  marks: OverviewMark[];
  cropDest?: string;
  contextDest?: string;
  baseDest?: string;
  bases: Base[];
};
// scene：new 对不上已有的，刚写下新底图；same 与 bases[base] 一样；none 没给底图
export type Kept = { shots: Shot[]; scene: "new" | "same" | "none"; base?: number };
// 概览图上的一个框：范围（全局 pt）、编号牌上的字（如 "3"、合成一条的 "3a"）、是不是点下处（画圈）、挪动时箭头指到哪
export type OverviewMark = { rect: Rect; label: string; point: boolean; to?: Point };
// 概览图：底图（PNG）与它覆盖的全局范围、要画的各条、写到哪
export type Overview = { base: string; covered: Rect; marks: OverviewMark[]; dest: string };
// cuts：逐字的横向分界（全局 pt，共 字数+1 个，按 UTF-16 计字），只有 textLayout 给
export type TextLine = { text: string; frame: Rect; cuts?: number[] };
export type TextRead = { text: string; source: "selection" | "ocr"; lines: TextLine[] };
// 辅助功能、屏幕录制；按住说话另要麦克风与语音识别。Windows 上都恒为 true
export type Permissions = { accessibility: boolean; screen: boolean; microphone: boolean; speech: boolean };
export type PermissionKind = keyof Permissions;
// 按住说话用哪个键：⌃（Windows Ctrl，默认）或 fn（只有 macOS 读得到）
export type TalkKey = "control" | "fn";
// 按住说话键：按着没有、是不是单独按着（按下后没再按别的键）。按了多久由界面计
export type PushKey = { held: boolean; alone: boolean };
// 按住说话听到的：字（边说边更新）、最近的响度 0–1、识别结束没有、出错的一句话、用的语言（如 zh-CN）
export type Heard = { text: string; level: number; done: boolean; error?: string; lang: string };

// ---- 项目即文件夹 ----
// <root>/<项目名>/mark.md        人和 Agent 读的整批说明（编号与 items 一致），每次改动后重写。
//                                intent 为 change-software 的条目（改 Mark 本身）单列一节，写组件与「文件:行」
// <root>/<项目名>/items/NNN.json 一条批注一个文件（Item）
// <root>/<项目名>/shots/NNN-*.png 这条批注的局部图、概览与粘贴的图（NNN-paste.png）
export type Project = { name: string; path: string; items: number; updatedAt: string };
// 换根目录时把原来的组搬过去：搬成的组名，与留在原处的组（名字与一句原因）
export type Moved = { moved: string[]; left: { name: string; why: string }[] };
// 与 contracts/annotation.ts 同义：改软件本身，还是处理软件里的内容
export type Intent = "change-software" | "act-on-content";
// ⌘ 拖动「把它挪到这里」：from 为拖起的元素范围，to 为松手处（全局 pt），onto 为松手处最深的元素
export type MoveTo = { from: Rect; to: Point; onto?: Element };
export type Item = {
  n: number; // 项目内编号，从 1 起，删除后不复用
  intent?: Intent; // 指向 Mark 自己的界面时为 "change-software"；其余暂不标
  kind: "element" | "area" | "point" | "text" | "image"; // image：直接粘贴进项目的一张图
  say: string; // 用户写的话
  target?: Target; // 指向时的现场。只有 image 可以没有（系统层拒绝其余种类缺它）
  area?: Rect; // 框选或点的范围（点为 1×1）
  point?: Point; // 选中整扇窗口（或几乎整扇）时点下的那一点：说明人指的是窗口的哪儿
  text?: string; // 选中或识别出的文字；区域为框里识别出的字
  ocr?: boolean; // text 是截图识别出来的（不是界面上的原文）：可能认错字，以图为准
  place?: string; // 给人与 Agent 读的位置：应用、窗口、范围在窗口里的方位（pt 与百分比）
  inside?: Element[]; // 完整落在框里的界面元素（至多 20 个），只有区域有
  overview?: { k: number; area: Rect }; // 画在 shots/overview-<k>.png 上；area 为那扇窗口底图覆盖的全局范围
  targets?: Target[]; // ⇧ 单击合成一条的几个元素（两个以上，按选中先后即 a、b、c）；每个的 chain[0] 是那个元素，target 是第一个
  moveTo?: MoveTo; // ⌘ 拖动：把 target 的元素挪到哪里
  shots: string[]; // 相对项目文件夹的路径：NNN-crop.png（细节）、NNN-context.png（框挤在一起时的全貌）、NNN-paste.png
  after?: After; // 改完后拍的改后图，与改前对照；没拍过时没有
  at: string; // ISO 时间
};

// 一条的改后图：shot 为 shots/NNN-after.png，before 为对照的改前图（相对项目文件夹）；没拍成时没有 shot，missing 说为什么
export type After = { shot?: string; before?: string; missing?: string; at: string };

// 拍改后图：按应用包名与窗口标题找回标注时那扇窗口（was 为它当时的范围），切出改前图那一块（area，当时的全局 pt），
// 按改前图 before 的像素密度写到 dest。路径都是绝对路径
export type Reshoot = { bundle: string; title: string; was: Rect; area: Rect; before: string; dest: string };

export interface MarkOS {
  // 权限：只查与跳到系统设置；不轮询、不弹系统框以外的东西
  permissions(): Permissions;
  // 麦克风与语音识别还没定时只弹系统的授权框，定过了才打开系统设置
  openPermissionSettings(kind: PermissionKind): void;

  pointer(): Point;
  // 点下位置的最深元素链。Chromium / Electron 等需要先开无障碍树的应用，由实现负责开启。
  // 跳过 Mark 自己的全部窗口（全屏拾取层、把手、面板），给出它们下面的他人界面；Mark 的界面由界面层用自己的组件树解析
  hitTest(p: Point): Target;
  // 前台应用当前选中的文字；没有返回 null
  selectedText(): TextRead | null;
  // 截 rect 到 dest（绝对路径，.png）。默认不含 Mark 自己的窗口；includeSelf 时留下把手与面板，只隐去盖满整屏的拾取层
  capture(rect: Rect, dest: string, options?: { includeSelf?: boolean }): Shot;
  // 把剪贴板里的图片存为 dest（绝对路径，.png）；剪贴板里没有图片返回 null。只在用户粘贴时调用
  clipboardImage(dest: string): Shot | null;
  // 识别 rect 里的文字：先试与之重合的原生选区，再用系统 OCR
  readText(rect: Rect): TextRead;
  // 放弃一条批注时释放选中那一刻冻结的整屏（见 MarkOSAsync.freeze）。编号已释放也不报错
  dropFrozen(id: number): void;

  // 项目文件夹
  root(): string; // 默认 ~/Mark（Windows %USERPROFILE%\Mark）
  setRoot(path: string): void; // 写进设置，之后一直用它；启动时的旧根目录搬家不再动它
  // 换根目录时把 from 下的组逐个搬到 to（同一个卷改名，跨卷复制核对后删旧）；同名的与搬不了的留在原处。两者互相包含时拒绝
  moveProjects(from: string, to: string): Moved;
  // 拾取层看门狗：盖满整屏的层开着时每 250ms 报一次 up，关上时报 false。界面停摆（1.5 秒不报、按 Esc 层不收、主线程卡住）时
  // 系统层自己收起层或退出进程，把键鼠还给用户。返回自上次报以来是否被救过（救过就退出拾取）
  overlayBeat(up: boolean): boolean;
  // 验收用：堵住主线程 ms 毫秒（系统层只在 MARK_WATCHDOG_TEST=1 时照做，否则返回 false）
  blockMainForTest(ms: number): boolean;
  // path 落在会被云盘同步的地方（iCloud 云盘、各家云盘、同步中的桌面与文稿、OneDrive）时说是哪儿，否则 null
  cloudPlace(path: string): string | null;
  // 旧版默认根目录 ~/Documents/Mark 搬到 ~/Mark：没设过根目录、新位置还没有时只做一次，启动时调。搬了返回从哪到哪
  migrateRoot(): { from: string; to: string } | null;
  projects(): Project[]; // 按 updatedAt 新到旧
  createProject(name: string): Project;
  renameProject(path: string, name: string): Project;
  items(projectPath: string): Item[];
  saveItem(projectPath: string, item: Omit<Item, "n"> & { n?: number }): Item; // 无 n 为新增
  deleteItem(projectPath: string, n: number): void;
  // 删掉 shots/ 里一张已经没有批注引用的图（去掉粘贴的图、撤销时限过后）；还有引用或不在 shots/ 里就报错
  deleteShot(projectPath: string, shot: string): void;
  reveal(path: string): void; // 在访达 / 资源管理器里打开
  // 开发版的 Mark 源码目录（mark-nsh/）。改 Mark 本身的批注靠它定位；发行版找不到源码时为 null
  sourceDir(): string | null;
  // Mark 自己的进程号：批注 Mark 本身时记进 app.pid。NSH 只给子进程的号，所以由系统层给
  ownPid(): number;
  // 截图的暂存目录（NSH 缓存目录下的 snip/，界面画得出里面的图）。进程里第一次调用时清掉上次运行留下的整屏与钉图
  snipDir(): string;
  // 按住说话：读键（便宜，界面每几十毫秒问一次；只读键盘状态，不要授权）与读听到的字（listen 之后）
  pushKey(key?: TalkKey): PushKey;
  heard(): Heard;
}

// 不阻塞界面的同名操作：在后台线程执行，返回 Promise。悬停、截图、识字、读剪贴板图片走这里，界面不卡。
// 悬停时保持至多一个 hitTest 在途：结果回来后，若指针已移动，再用最新位置发下一个。
export interface MarkOSAsync {
  hitTest(p: Point): Promise<Target>;
  selectedText(): Promise<TextRead | null>;
  capture(rect: Rect, dest: string, opts?: { includeSelf?: boolean }): Promise<Shot>;
  readText(rect: Rect): Promise<TextRead>;
  clipboardImage(dest: string): Promise<Shot | null>;
  // 键盘：拾取层是不激活应用的面板，Mark 不抢前台（Darwin 27 上也抢不到）。takeKeyboard 让盖在 frame 上的那扇
  // 拾取层面板成为键盘窗口（点在哪儿都不让出），打字与 Esc 才到得了输入框；前台与菜单栏仍是原应用。
  // NSH 的 Window.focus() 做不到这一点（overlay 只在需要时才拿键盘）。在主线程上做，只有后台版本。返回是否拿到
  takeKeyboard(frame: Rect): Promise<boolean>;
  // 选中即冻结：点下或框完的那一刻截下点所在的整块屏，留在内存里，返回编号。之后输入框出现、焦点变化、
  // 原应用重画都不影响它。capture 只能事后截，会截到后来的画面，所以要这一步。默认不含 Mark 自己的窗口
  freeze(at: Point, opts?: { includeSelf?: boolean }): Promise<number>;
  // 确认时：从冻结的整屏写底图、必要时的全貌图与细节图，然后释放。返回写下的图（全貌在前）与画面和底图的关系
  keepFrozen(id: number, spec: Keep): Promise<Kept>;
  // 概览图：底图上按各条范围画细朱红框（点下处画圈）与编号牌，编号牌放框外、互不相压
  renderOverview(spec: Overview): Promise<Shot>;
  // 框里有什么：完整落在 rect 里的界面元素（角色与名字，至多 20 个，限时）。没有授权或读不到时为空。
  // hitTest 只给一点下的一条链，说不清一个框里有什么，所以另有这一项
  elementsIn(rect: Rect): Promise<Element[]>;
  // 屏上文字的排布：截 rect（不含 Mark）识字，每行带逐字分界。「框文字」开着时预读指针下的整扇窗口，
  // 拖动时就能像选字一样按字高亮、松手即得那段字。readText 只给框里读到的整行，分不出从哪个字到哪个字，所以另有这一项
  textLayout(rect: Rect): Promise<TextRead>;
  // 按住说话：开始听（只用本机识别，声音不出这台电脑；langs 按偏好排，本机识别不了就换下一个）。要语音识别与麦克风授权，
  // 没定过时弹系统框，所以在后台等。返回用的语言；没授权、没本机听写或 Windows（还没做）时拒绝，message 是给人看的一句话
  listen(langs: string[]): Promise<string>;
  // 松开：关麦克风，等最终结果（至多约 1.5 秒），给听到的字
  stopListening(): Promise<Heard>;
  // 拍改后图：找回那扇窗口单独截（别的窗口挡着也截得到它），切出改前那一块写到 dest。没找到窗口为 null；
  // 那一块已不在窗口里、没授权或 Windows（还没做）时拒绝
  reshoot(spec: Reshoot): Promise<Shot | null>;
  // 系统的选文件夹窗口（可新建文件夹），从 start 开始；在主线程上开，只有后台版本。选了给绝对路径，取消为 null
  chooseFolder(start?: string): Promise<string | null>;
  // 下好的更新能不能装（macOS：新版本满足正在跑的 Mark 的签名要求，授权才不会掉；要解包与 codesign，在后台做）。
  // null 可以装，否则是不能装的原因（一句话，以「请从源码构建更新」结尾）。appId 是 nsh.json 的 id。Windows 恒为 null
  updateSigner(appId: string): Promise<string | null>;
  // 截图：截下点 at 所在的整块屏（不含 Mark 自己的窗口，钉在屏上的图也不进来），原图与打码底图写进 dir（snipDir）。
  // 标注画在界面层，导出也在界面层画成 PNG 字节，所以系统层只管取像素与落盘
  snapScreen(at: Point, dir: string): Promise<Snap>;
  // 界面画好的 PNG 字节写到 dest（绝对路径的 .png，原子写），给出像素尺寸
  writePng(bytes: Uint8Array, dest: string): Promise<Shot>;
  // 把 path 那张 PNG 放上剪贴板（替换原来的内容）。只在用户点复制时调用；Windows 还没做，明确报错
  copyPng(path: string): Promise<void>;
  // 系统的另存为窗口，文件名先填 name（在主线程上开）；取消为 null。Windows 还没做，明确报错
  saveAs(name: string): Promise<string | null>;
}
