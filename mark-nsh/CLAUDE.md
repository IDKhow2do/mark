# Mark · 全局批注（macOS / Windows）
[上一级](../CLAUDE.md)

界面只经 os.ts 碰系统。system.ts 决定用哪个实现。

- os.ts MarkOS 接口（Permissions 四项：辅助功能、屏幕录制、麦克风、语音识别，PermissionKind 同名；pushKey 可指明读 ⌃ 还是 fn（TalkKey）；Item 另有 targets 合成的几个元素、moveTo 挪到哪、after 改后图；后台版本另有 reshoot 拍改后图；Keep 给 marks，全貌图与概览画法一致）：读屏 hitTest、读文字（textLayout 另给每行逐字分界）、截图（可含 Mark 自己）、剪贴板图片、权限、项目文件夹（含删一张没被引用的图 deleteShot）、自己的进程号 ownPid、更新前核对签名 updateSigner（后台）、按住说话的键 pushKey 与听到的字 heard；截图的暂存目录 snipDir；只有后台版本的拿键盘 takeKeyboard、截下一整块屏 snapScreen（Snap：原图与打码用的缩小底图）、写图 writePng（先写 .part 再换名）、把 PNG 放进剪贴板 copyPng、另存为窗口 saveAs、选中即冻结 freeze / keepFrozen（确认时写底图、细节图与必要时的全貌图，放弃用 dropFrozen）、概览图 renderOverview、框内元素 elementsIn、开始与停止听写 listen / stopListening（只在本机识别）。界面与系统层的唯一契约。
- os.native.ts 真实实现的绑定：取 os/ crate 生成的 MarkOS 模块，类型与 os.ts 逐项对照，导出 os 与 osAsync。
- [os/](os/CLAUDE.md) Rust 系统层 mark-os：macOS（AX、ScreenCaptureKit、Vision、剪贴板）与 Windows（UIA、截图、OCR、剪贴板）各一份，项目文件夹跨平台。
- os.mock.ts 内存替身：一块带嵌套元素的假屏幕、内存里的项目文件夹、假剪贴板图片与假的冻结截图暂存；授权可只给几项（其余算开着），按住说话的键可指明是 ⌃ 还是 fn（界面问的正是那个键才算按着）；写批注、冻结与写图（记着写过的底图，changedScene 时当窗口变了）、画概览、删批注、删图（还有批注引用时报错）、拿键盘、拍改后图（windowGone 时找不回窗口）、换根目录、搬组与选文件夹（nextFolder 设好「用户」选的路径）、截图的取屏（不写文件）、写图、复制与另存为（nextSave 设好「用户」选的路径）记入 mock.journal；只列当前根目录下的组，iCloud 云盘（syncedDocuments 时还有桌面、文稿）下算云盘。预览与测试都用它。
- system.ts 接缝：os()（同步：权限、指针、项目文件夹与换根目录）与 osAsync()（后台：悬停、截图、冻结截图、框内元素、识字与屏上文字排布、剪贴板图片、拿键盘、选文件夹、截屏与写图、复制图片、另存为），install() 由入口装上实现，asyncOf 给替身包 Promise。
- geometry.ts 纯几何：把手尺寸 HANDLE / SLOT / PILL / OPEN（展开 287pt：标注 文字 截图 | 四个）、朝有空的一侧展开 openSide、审阅下拉的上下摆放 dropAt、拖动跟手、磁吸（离桌面外沿 MAGNET 内连续吸过去并变成细条，角上贴角、对角有滞后，两屏相接的边不吸：pullOf / pulled / settle）、贴边收细条、展开朝向带滞后（sideOf：右边放不下才朝左，回到朝右要多空出 HOP_HYST）、拉回、就地输入的摆放（框下边外侧、上边外侧、几乎整屏时框内右下角）与夹紧、手势提示让开正在选的东西 hintOnTop、面板摆放、元素名小签的位置（只用可见区）、外扩 grow 与外框 bound。
- ink.ts 截图标注（矢量，导出时才成像素）：Tool（矩形、箭头、画笔、荧光笔、文字、编号、打码）、Shape、drawShapes（截图层与导出同一套画法；打码取缩小的底图放大，成块）、shapeBox、renderPng（离屏画布按原分辨率画选区与标注，转 PNG）、useRenderer（测试与预览换成替身）。
- snip.ts 截图（类似 PixPin）的状态机：startSnip 先退出拾取、查屏幕录制授权、截下指针所在那块屏；悬停吸附窗口或控件（太小的往外一级，snapRect），单击选它、拖动框一块，选好后可挪、拖把手改大小、方向键微调（⇧ 十倍，nudge）；工具在选区里画，⌘Z / ⇧⌘Z；finish 复制（回车、⌘C）、存进当前组（⌘S，一条 kind image）、另存为（⇧⌘S，取消留在截图里）、钉在屏上；Esc 先放弃打的字再放弃截图。
- pin.ts 钉图的状态与动作：addPin（1:1）、movePin、zoomPin（绕指针，10%–800%，露一下比例）、resetPin（⌘0）、fadePin（⌥ 滚轮，20%–100%）、复制、存进当前组、另存为、关掉；pinClipboard 只在用户点了才读剪贴板。只在这次运行里有，不存盘。
- textsel.ts 框文字的选字规则（纯函数）：按阅读顺序排行、指针落在哪个字的分界、从一个字到另一个字选中的字与每行一段高亮。
- dock.ts 把手的位置状态：影子（带平滑速度，供拉伸；带磁吸几成；从展开起拖时按 spring-soft 逐帧收起的 fold；带滞后的展开朝向 side，换边计数 mark.hops）、落定动画、落定计数 settled（晃一下或压扁）、贴边、展开朝向、窗口预留、持久化、拖动采样。
- self.ts Mark 自己的组件树：part() 给部件登记名字，selfAt() 按指针给出 Mark 的部件链（组件名，开发版带「文件:行」）。系统层跳过 Mark 的窗口，Mark 的界面由它解析。
- sources.mjs 生成 sources.json：部件名 → 「文件:行」，按 part("名字", …) 的调用行；--check 只核对。package / verify 运行，台账 mark-self 探针核对。
- sources.json 生成物，进库：NSH 运行时的调用栈只到 bundle.js，源码位置只能在构建前算好。
- pick.ts 拾取状态机：不激活 Mark，开始时重查辅助功能授权 access；一套手势（单击选元素、拖动框区域、⌥ 单击记位置，⇧ 单击把元素加进开着的这一条（adding 时输入框开着也接着悬停，再点去掉，targets）、⌘ 拖动「把它挪到这里」（moveTo：拖起的元素、松手处与那里的元素，不写字也能记），文字开关 textOn 开着时拖动框文字：后台预读指针下那扇窗口的字，拖动中按字高亮 selecting，松手即开输入框，没框到字时框旁 whisper 说没读到并可 asArea 改成框区域）、撤销 undo、悬停链（先问 self，再问系统层；至多一个在途，最新者胜；热区 stickiness：指针在当前元素外扩 M.slop 内不换到旁边或外层，新元素停够 M.dwell 或进得够深才换，读到空不收起；悬停没跟上或不是在点下处读到的，单击重新取点下元素，否则选看到的高亮；调粗过的粒度才沿用）、粒度（外框相同的几级算一级 usefulLevels / nextLevel，换粒度后 crumb 露出层级 crumbOf，M.crumb 后淡回）、框选、草稿（选中即冻结现场；images 为已附的粘贴图，pasteShot 粘一张并返回文件名）、确认写入（带位置说明 place）；元素、区域与点不写字不记（空回车只在输入框里提醒 nudge），Esc 连同冻结的截图丢掉；指向 Mark 自己的记为 change-software。
- scene.ts 拾取的现场：选中那一刻冻结整屏（catchScene），区域同时读框里的字与元素（readScene），元素读它上面的字（readElement：界面树的值，没有再识字），确认后写图并补写这一条、重画概览（keepScene），放弃即释放（dropScene）。
- overview.ts 交接图的取舍：同一扇窗口（应用、标题、位置大小都一样）的几条共用 shots/overview-<k>.png（windowKey、overviewFor、marksOf：合成的一条每个元素一个框 3a / 3b…，挪动的一条带箭头；partLetter）；范围小（不到窗口四分之一或长边不到 400pt）才要细节图（needsCrop）；框与同窗口的框嵌套或重叠六成以上另写全貌图（crowded）；redraw 按现有条目排队重画概览；imageTokens 估一张图占多少 token。
- projects.ts 项目即文件夹：列表、当前项目（复制当前组即合上，下一条进新组；根目录搬家时跟着换）、新建、改名、打开、复制提示词、改删批注（删后重画那扇窗口的概览）、后台补写一条 amend、粘贴图片进 shots/（后台读剪贴板，取最小的空号，返回文件名），一张图自成一条（kind image；saveImageItem 把截图的字节存成这样一条），removePasted 去掉一张粘贴的图与说明里的「[图片 #k]」（M.toast 内可撤销，过了才删文件）；这次记下的条目栈 lastMade / undoLast。
- attach.ts 粘贴图片的编号与指代（纯函数）：编号取自文件名（NNN-paste.png 是 #1，NNN-paste-k.png 是 #k），不重排，再粘贴取最小的空号；说明里写「[图片 #k]」（tokenOf），dropToken 去掉某张的指代；keepAtomic 让输入框里的指代成一整块（NSH 的 Input 只有纯文字，做不出原子小块，删与打字的原子性在这里补）。
- importer.ts 一次性把 NSH Storage 里 0.3 版的项目导入为文件夹，旧键保留；0.3 版记录的形状也在这里。
- guard.ts 拾取层看门狗的界面一半：盖满整屏的层（拾取层、拖把手的影子层）开着时每 250ms 向系统层报平安（overlayBeat），关上时报 false；返回值说刚被救过就退出拾取并说一句。真正兜底的是系统层的看门狗，不靠界面活着。
- talk.ts 按住说话：只在拾取中每 40ms 读一次键，设置里选的键（默认 ⌃，Windows Ctrl；macOS 可选 fn）单独按住 M.talkHold 开始听，听写语言按设置排前面，没有输入框先像单击一样选中；听到的字接进输入框（joinSpoken），松开收尾；组合键、Esc、换草稿作废；没授权时输入框上写原因（talk 信号）。选 ⌃ 的理由写在文件头。
- ui.ts 提示条、面板开关（可带要指到的那条）、审阅下拉开关与正在改的那条，「↑ 选大一圈 · ↓ 选小一圈」看没看过（stepTip，存 Storage "mark.tip.step"，换过一次粒度就不再出现），固定的应用内快捷键 UNDO（撤销）与 PREFS（设置 ⌘,）。
- prefs.ts 设置的状态与规则（不画界面）：开始标注与截图的快捷键（截图默认 ⌥⌘A，理由写在 DEFAULTS 旁；两者不能相同）、按住说话 ⌃ / fn、听写语言、更新渠道（正式版 / 每夜版，Channel），存在 Storage "mark.settings"，读时认不得或冲突的项回到默认；设置窗口开关（已开着就提到最前）；录快捷键（recording、takeStroke：冲突写原因接着录，Esc 作废）；strokeOf 按物理键位把按键写成快捷键、canonical 规范写法、conflictOf（单按一个键、只带 ⇧、Mark 自己的 ⌘Z ⌘V ⌘,、系统常用键，Windows 的 Win 组合）；armShortcut 按设置注册系统级的开始标注或截图，改了即换、录制中让出来，被占用时 taken 按名字写一句；loginItem 开机启动的读写（预览换成替身）。根目录不在这里（root.ts）。
- hop.ts 把手换边一跳（皮克斯式：预备压扁、笔沿弧跳过抓手并在空中拉长、抓手晚一点滑过去、落地压扁至多回弹一次）：springAt（弹簧解析解）、slotX / hopDistance（收起的把手里笔与抓手的位置）、hopPose（某一刻的样子，纯函数）、Hop（进度账本：从静止起跳要预备，半空中折返从当下接着走）、createHop（原生动画值，进度采样成关键帧一次交给原生；减少动效时交叉淡入）。只给拖动的影子，外框不动。
- root.ts 换批注文件夹（根目录）：changeRoot 开系统的选文件夹窗口（可新建文件夹）→ 选在云盘里（cloudPlace）先提醒、可仍然使用 → 原来有组时问一次搬过去 / 只换位置 → setRoot 写进设置（之后启动时的旧根目录搬家不再动它）→ moveProjects 搬组（改名或复制核对后删旧，同名的留在原处并写原因）→ 当前组跟着换。rootAsk 是要问的那句，choosingFolder 时面板失焦不收，tilde 把主目录缩成 ~。
- after.ts 改后图：beforeOf（改前图与它覆盖的范围：细节图、全貌图或概览图）、reshootProject（每条按应用包名与窗口标题找回窗口，单独截下与改前同一块，写 shots/NNN-after.png 记进这条；找不回的写原因）、projectOfLink / openLink（mark://reshoot?project=<已有的组>，不认任意路径）、reshootAndShow（拍完提示并打开这个组的面板）。
- prompt.ts reshootLink 拼 mark://reshoot 链接；describe 认得合成的一条（几个元素）与挪动（X → Y）；folderPrompt 生成复制给 Agent 的短提示词（先看概览图，编号对应条目，注明细节图时再打开；先按可搜文字与标识 grep；图与文字冲突以图为准；按编号回报改了哪个文件，再打开 mark://reshoot 链接让 Mark 拍改后图对照），改 Mark 本身的批注单独列出组件与「文件:行」。describe 生成目标描述，placeOf 生成位置说明（应用、窗口、方位、pt 与百分比）。
- design.tsx 唯一的视觉入口：读 design/tokens.json，给出颜色、截图标注的颜色与粗细 INK、字体、圆角、阴影、尺寸、时长、三种弹簧、交互状态表 STATE，纸面与玻璃珠材质，看大图的压暗层 SCRIM，缩略图边长 Z.thumb，以及组件 Icon、ToolButton（全部状态）、Toggle、Group、Separator、Tip（自绘提示）、Notice（提醒条：权限等）、Badge（一行等宽数字，超过 99 写 99+，宽按字数算、字多了横向变长）、CountBadge（记下一条时胀一下）、Button、Label、Switch（开关）、Segment（分段二选一）、Keycap（可录的快捷键键帽）、Dot（提醒小点：有新版本）。
- Handle.tsx 把手：收起是一颗玻璃药丸（抓手、朱红「标注」、件数；角标左边缘钉在图标右边缘，只往外长）；悬停朝有空的一侧弹开，抓手那端不动：标注 文字 截图 | 交出去 新建组 历史 撤销 ⌄（审阅）；离开稍等再收，审阅下拉开着时与它算一处。自绘提示带快捷键，没有系统菜单。贴边细条落定时压扁一下，角上时贴墙的角不圆；Morph 是被边缘吸住时从胶囊渐变成细条的影子。拖动的影子（Pill 的 hop）换展开朝向时笔与抓手跳一下（hop.ts），外框照旧跟手。展开时拖走：影子收起，落定后不立刻展开（离开再回来或挪一下停够才展开）。拾取中只有按钮接指针，抓手与空白透给拾取层，可被批注。
- Stage.tsx 每块屏一扇透明拾取层（就地输入框的看大图画在这里；合成一条的每个元素一个框与字母、⌘ 拖动与挪动的一条画箭头 Arrow、记下后的编号带 3a 与箭头；不激活 Mark 的面板，显式 focusable，focus 后请系统层把它定为键盘窗口；可见区变化不重建）：高亮与名称条（只写名字，有得换时带 ↑↓，第一次换之前写明「↑ 选大一圈 · ↓ 选小一圈」，刚换时露「外一圈 › 这一圈 › 里一圈」再淡回；在元素间按 spring-hover 弹簧滑过去，可中途改道；减少动效时只淡一下）、框、编号、框文字的逐行高亮与框旁一句话（正在识别、没读到并给「改成框区域」）、拖动影子（顺着速度拉长、落定回弹；从展开起拖时逐帧收起 GhostPill；离桌面外沿近时画 Morph 吸过去变细条，落定接着变成细条）、落定动画、手势提示（只在拾取中）。按住 ⌥ 变十字光标。按住 ⌥ 时指针处出点与会记下的坐标、提示里 ⌥ 一项亮起；没开辅助功能时提示上多一条提醒（点它去设置）。名称条与提示都避开菜单栏和程序坞。
- Snipping.tsx 截图的界面：SnipWindow 盖住指针所在那块屏（不激活 Mark 的面板，focus 后拿键盘），SnipLayer 画冻结的画面、选区外压暗、选区边框与八个把手、像素尺寸、悬停吸附的框、标注（与导出同一个 drawShapes）、文字输入框、工具条（7 个工具、6 色、3 档粗细、撤销重做、放弃、钉住、另存为、存进当前组、复制）、底部一句怎么用。
- Pinned.tsx 钉图的界面：PinWindows 每张一扇无边框、浮在最上面、带系统阴影的窗（新钉的先拿着键盘）；PinView 拖动挪、滚轮与捏合绕指针缩放并露百分比、⌥ 滚轮改透明度、双击关；PinMenuWindow 右键菜单（Mark 自己画，不用系统菜单：复制、存进当前组、另存为、原始大小、关掉）。
- Review.tsx 审阅下拉：把手下方（贴底时上方）列出当前组，新的在上，顶行右边的齿轮打开设置（有新版本时齿轮上一个小点）；悬停一行可改字（粘贴图片挂到这条并插入「[图片 #k]」）、删除（点两次），点一行打开文件夹页并指到那条，点缩略图看大图；长组露 6 行可滚，底部打开文件夹页，多行批注在行里用 ↵ 标出换行。不激活 Mark 的面板：打开即拿键盘，前台仍是原应用。Esc、失焦、指针离开把手与下拉都收。数据全走 projects.ts。
- Composer.tsx 就地输入框：目标描述、读文字、原文、批注与确认；按住说话时顶上一行换成「正在听」与波形，没听成写原因。回车记下、⇧回车换行，长到 8 行为止再滚动；空回车时占位字换成「先写一句」并描朱红边。粘贴图片即记下这条、图存成 NNN-paste.png，光标处插入「[图片 #k]」（删到它整块删，图还在），输入框下方一排缩略图（Attachments），框跟着长高。
- Attachments.tsx 粘贴图片的界面：Attachments 一排方形缩略图（左下角 #k；悬停出 ×，去掉连同说明里的指代，行里有「撤销」，时限过了才删文件；点开看大图），ImageViewer 看大图（压暗、按屏幕放下、滚轮与捏合缩放、点压暗处关、写第几张），ViewerWindow 给面板与审阅下拉开的看图窗口；viewing / openViewer / closeViewer / stepViewer 看图状态。就地输入框、面板的批注行共用，审阅下拉只用看大图。
- update.ts 应用内更新：更新源接缝 UpdateSource（真的是 nsh/updater：清单签名、版本只升不降、大小与 SHA-256 由它验；macOS 另经 osAsync().updateSigner 验新版本与正在跑的 Mark 同一个签名），状态 updateState（没开、已是最新、有新版本、下载中、等标完、安装中、失败一句话）、newVersion / hasUpdate（齿轮上的点）、checkUpdate、applyUpdate（下载 → 核对 → 拾取中或输入框开着就等）、startUpdates（启动时与每 6 小时）、updateLine（设置与托盘共用的一句话）。开发版与没配更新源的包不查、不联网。
- Settings.tsx 设置窗口（普通窗口，会激活 Mark；隐藏标题栏，纸面与面板同一套变量）：存储位置（路径、在访达中显示、更改…，换的途中的询问复用 Library 的 RootAskBox）、快捷键（开始标注的键帽可录、恢复默认、冲突与被占用写在下面；按住说话 ⌃ / fn 分段二选一）、权限（四项已开或「去开启」，窗口拿到焦点与每次打开时重查）、通用（开机启动开关，改不了写原因；听写语言）、关于（版本与构建、更新一行：现状、进度条、更新内容、检查更新 / 更新 / 再试一次，有新版本时小标题旁一个小点；更新渠道；GitHub 源码链接、许可）。SettingsPage 给预览铺用。
- Library.tsx 项目面板：项目列表（悬停行与当前行露出复制提示词、在访达中显示）、文件夹页（从审阅下拉点进来时滚到那条并标出）、改名、删除确认、粘贴图片的一排缩略图（Attachments；编辑时粘贴在光标处插入「[图片 #k]」；看大图时面板不因失焦收起）、权限提示（列表与文件夹页都有）、「项目」下的批注文件夹路径（点它或「更改…」换位置，旁边在访达中显示；换的途中的提醒与询问画在下面，见 root.ts）、底部设置行（快捷键跟着设置写，右边齿轮打开设置窗口，有新版本时齿轮上一个小点）；每条批注右边可复制、在访达中显示；文件夹页有「拍改后图」，拍过的条目改前改后并排（BeforeAfter，没拍成写原因）；文件夹页里直接 ⌘V 粘贴一张图自成一条。快捷键开始拾取时面板留着且不接指针，可被批注。
- Mark.tsx 装配点 launch()：挂全部窗口（含审阅下拉、设置窗口与看图窗口），先读设置与「换粒度」提示看没看过，接 mark://reshoot 链接（UrlScheme，交给 after 的 openLink），启动时把旧的 ~/Documents/Mark 搬到 ~/Mark（只一次），挂截图层与钉图窗口，绑 Esc（先关看大图，再截图、拾取、钉图菜单、拿着键盘的钉图，再审阅下拉、再面板；截图中与拾取中另注册系统级 Esc，两路同一次按键只算一次）、看大图时的 ←/→、↑↓、⌘V（文件夹页）、⌘Z（撤销，非输入中）、⌘,（设置，拾取中先退出拾取）、开始标注与截图（设置里可改，默认 ⌥⌘M / ⌥⌘A，应用内与系统级都跟着换；shortcut 为 false 时不注册系统级的）、截图中的回车 / ⌘C / ⌘S / ⇧⌘S / ⇧⌘Z / 方向键、钉图拿着键盘时的 ⌘C 与 ⌘0；录快捷键时应用内快捷键都把按键交给录制（appKey），Esc 只取消录制；macOS 应用菜单（标准菜单加「设置…」），启动时开始查更新（startUpdates），托盘（开始批注、截图、钉住剪贴板里的图、项目、设置…、检查更新（有新版本时写版本号，点了去设置）、退出），启动迁移。
- App.tsx 正式入口：install(os.native) 后 launch()。
- Preview.tsx 预览与测试入口：装替身；preview.showcase 把全部部件铺进一扇窗供截图，preview.say 让输入框一出现就写好一句，preview.items 另建一组 N 条看件数角标，preview.permissions 假装几项授权，preview.paste = N 输入框写好那句后粘上 N 张图，preview.step 悬停一出现就变粗一级、之后每秒来回换（截图时层级一直露着），preview.update 换上不联网的更新源替身（指定新版本与哪一步出错，步骤记在 Storage "mock.update"），preview.settings 启动即开设置（showcase 里画在窗中央），开机启动换成存在 Storage 的替身（preview.loginFails 时改不了），preview.saveAs 是截图另存为时「用户」选的路径；截图导出换成只有 PNG 头的替身 fakePng（无头里没有离屏画布），showcase 里截图层与钉图也铺在窗里。
- Probe.tsx 真机验收入口（只给 proof/ 用）：看门狗验收的组合键（让界面线程忙、堵住主线程）、真实系统层 + 内存项目文件夹（截图写到 /tmp/mark-proof），不注册 ⌥⌘M、不读剪贴板（截图验收复制后只读回刚放上去的那张），截图与钉图的状态和导出的图也记下（--snip），启动后开始拾取一次，每一步打印 PROOF 行（只记夹具里的名字与文字）；夹具标题带「慢识字」时识字故意慢，供验收识字途中按 Esc；拍改后图用真的系统层并记下找没找到窗口。
- [proof/](proof/CLAUDE.md) 夹具上的真机验收：自建一个夹具应用，只向它和 Probe 发合成输入，证明键盘、Esc、截图内容与输入框位置。
- textsel.test.ts 选字规则单测：行内从某字到某字、跨行按阅读顺序、反着拖、落在行外、没有分界时均分。
- geometry.test.ts 几何单测，含两块不同缩放的屏、手势提示让位、磁吸（单调、连续、偏差有界、角上滞后、两屏相接不吸）与展开朝向的滞后（分界上来回抖只换一次）。
- hop.test.ts 换边一跳的曲线：弹簧解析解、镜像排布、从静止起跳连续且越过至多一次、弧高与缩放有界、约 320–420ms、半空中折返屏上位置连续。
- drag.test.tsx 拖动端到端：逐帧误差（磁吸范围外为 0、范围里不超过磁吸距离）、按下时窗口不动、贴边与拉回、不松手拖近边缘逐渐变细条、展开时拖走按弹簧收起（手动时钟逐帧取宽度）与落定后的安静期、越过展开朝向的分界只跳一次（分界上抖不再跳）、真实窗口逐帧位移。
- overview.test.ts 交接图单测：同一扇窗口九条只出一张概览、编号 1–9 齐全，细节图只给小范围，九条的图加起来不到 6k token；删一条后重画概览；窗口变了或框嵌套时另写全貌图。
- multi.test.tsx 合成一条与挪动端到端：⇧ 单击加元素与去掉、字母与 targets、概览上的 1a / 1b；⌘ 拖动的箭头、松手处的元素、不写字也记、概览与全貌图带箭头终点。
- talk.test.ts 按住说话单测：按够才听、先选中再听、边说边进、接在原话后、短按与组合键不算、中途作废恢复原话、没授权写原因、Esc 关麦克风。按住多久用手拨的钟（useTalkClock）、读键由测试调 tickTalk，不靠真实计时，慢机器上结果一样。
- hover.test.ts 悬停节流与热区单测：至多一个读屏在途、走远的结果作废；共边与里外层边上抖 1 秒高亮至多换一次，贴边进里层要停够，调粗的粒度小幅移动不丢；外框相同的几级算一级、↑↓ 一次跳过、层级至多三级。
- handle.test.tsx 把手第二版端到端：悬停展开与稍等收起、朝向与抓手钉住、件数角标挪位、件数 1 / 9 / 13 / 99 / 120 时角标一行（99+）且只往外长不压图标、提示延时与快捷键、没有系统菜单。
- front.test.tsx 键盘归属端到端：拾取层拿键盘而不激活 Mark、输入框出现时再要一次，没开辅助功能的提醒，按住 ⌥ 的点与坐标。
- review.test.tsx 审阅下拉端到端：打开与次序、空组、改字与删除、点一行进文件夹页、长组滚动、Esc / 点别处 / 指针离开才收、贴底放上方。
- pick.test.tsx 拾取端到端：悬停链（层级露出后淡回、第一次的提示跨启动记得）、就地输入的位置与多行、不写字不记（提醒在输入框里）、一套手势与文字开关、框文字从某字到某字与跨行、空白处框旁提示与改成框区域、手势提示、选中即冻结与确认切图、区域的字与元素与位置说明、粘贴图片（光标处插入指代、下方出缩略图）、撤销、Esc。
- attach.test.ts 粘贴图指代单测：编号取自文件名、最小空号（等着删的不算空）、去掉指代时空格只留一个，指代整块：退格、删一段、往中间打字。
- attachments.test.tsx 粘贴图片端到端（就地输入框）：粘两张插入两个指代与两张 56pt 缩略图、退格整块删；去掉一张连指代、撤销放回、时限过了才删文件；看大图 ←/→、Esc 与点压暗处关、输入框留着；记下的说明存「[图片 #k]」。
- update.test.tsx 应用内更新端到端（替身更新源）：没有新版本、有新版本（两处齿轮与关于上的点、更新内容、进度、核对后装）、下载失败、清单签名不对、包校验不过、macOS 签名不同（请从源码构建更新）、拾取中等着、换每夜版渠道、开发运行不联网。
- snip.test.tsx 截图端到端：⌥⌘A 与把手按钮开、悬停吸附露像素尺寸、单击选与拖动框、方向键挪、四种标注与撤销重做、复制写原分辨率并进剪贴板、存进当前组、另存为取消与选好、钉图（1:1、先拿键盘 ⌘C 与 Esc、自绘右键菜单）、没授权不截。
- pin.test.ts 钉图与选区算术：绕指针缩放与夹紧、⌘0、透明度、挪动、关掉，钉住剪贴板图按屏幕倍数换 pt 并夹进可见区；选区把手、改大小、吸附往外一级、夹进屏幕。
- prefs.test.ts 设置规则单测：截图快捷键默认 ⌥⌘A 且与开始标注互不相同、按键按物理键位写成快捷键、规范写法、单按与只带 ⇧ 不收、Mark 自己的键与系统常用键冲突写原因、录制收下与 Esc 作废、读设置时坏的项回到默认、听写语言次序。
- settings.test.tsx 设置窗口端到端：⌘, 与两处齿轮打开、五节都在；录制中按 Mark 自己的键写冲突且不撤销、Esc 取消；设置跨启动保留且把手提示跟着换、恢复默认；⌃ / fn 与听写语言持久；缺的授权「去开启」打开对应系统设置；开机启动开关与改不了的原因；更改存储位置走同一套流程。录制框收按键（onKeyDown）无头测不到，见 prefs.test.ts。
- library.test.tsx 项目面板端到端：新建改名、打开、复制提示词、改删、粘贴图片（插入指代、去掉一张连指代）、继续添加、Esc。
- self.test.tsx 自标注端到端：点把手（含撤销按钮）、面板里的一行或审阅下拉里的一条，取到部件与源码行，截图保留 Mark，提示词单列。
- root.test.tsx 换批注文件夹端到端：搬过去（组与当前组都到新位置）、只换位置、iCloud 云盘与同步中的文稿先提醒（仍然使用 / 重新选 / 取消）、取消选择不变、在访达中显示。
- after.test.tsx 改后图端到端：链接拍图、改前改后并排、窗口关了逐条写原因、认不得的链接不拍、面板按钮。
- prompt.test.ts 提示词单测：外部批注与改 Mark 本身的批注分开列，先看全貌图；位置说明的方位、pt 与百分比。
- importer.test.tsx 旧数据导入。
- shots.test.tsx 在 macOS 真实窗口生成 shots/：只用指针、只点 Mark 自己的预览窗口，不按键。
- nsh.json 应用版本、openUrl 只许 https（设置里的源码链接）、macOS 菜单栏应用（accessory）与屏幕录制、麦克风、语音识别的说明、窗口种类（含 overlay）、fs.read 默认根目录 ~/Mark（缩略图）与 NSH 缓存目录（截图暂存：冻结的画面与钉图），schemes 认 mark://（拍改后图的链接），"rust": "os" 接入系统层 crate。
- tsconfig.json 继承 NSH 类型配置，可导入 design/tokens.json。
- [icons/](icons/CLAUDE.md) 应用与工具图标。
- [shots/](shots/CLAUDE.md) 各状态的真实窗口截图。
- verify.sh 视觉值守卫（probes/mark-tokens.mjs）、类型检查、无头测试、真实窗口拖动测量与截图。
- package.sh 打包本机 Mark.app：单一进程，mark-os 链进应用；用 Apple Development 稳定签名，授权不随构建失效。
- README.md 操作、数据、权限与开发。
- .gitignore 排除本机缓存、构建目录与签名钥匙（keys/、*.secret）。
- RELEASING.md 发布与应用内更新：更新器验什么、要哪把钥匙放哪、一次性准备（keygen、GitHub secret、nsh.json 的 updater）、版本号、CI 要加的签清单步骤、macOS 包本机签名。

依赖方向：App / Preview / Probe → Mark → Settings / Handle / Stage / Library / Review / Composer / Snipping / Pinned → Attachments → talk / after / root / update / snip → pin / ink → pick → scene / dock / projects / self → overview / geometry / hop / prompt / prefs / attach → ui → system → os。Settings 借 Library 的 RootAskBox；update 读 prefs 的渠道，经 system 核对签名；prefs 只认 ui 与 NSH，不碰系统层。snip 截图前退出拾取，存进当前组与钉图都借 projects / pin；ink 只认 design 与 os 的类型。Review 另借 Handle 的停留计时（holdHandle / collapseSoon），Handle 不认识 Review，只经 ui 的信号开关它。只有 App.tsx 与 Probe.tsx 认识 os.native.ts，只有 Preview.tsx、Probe.tsx（借内存项目文件夹）与测试认识 os.mock.ts。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
