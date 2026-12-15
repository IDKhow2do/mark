# Mark · 全局批注（macOS / Windows）
[上一级](../CLAUDE.md)

界面只经 os.ts 碰系统。system.ts 决定用哪个实现。

- os.ts MarkOS 接口（Permissions 四项：辅助功能、屏幕录制、麦克风、语音识别，PermissionKind 同名；pushKey 可指明读 ⌃ 还是 fn（TalkKey）；Item 另有 targets 合成的几个元素、moveTo 挪到哪、after 改后图；后台版本另有 reshoot 拍改后图；Keep 给 marks，全貌图与概览画法一致）：读屏 hitTest、读文字（textLayout 另给每行逐字分界）、截图（可含 Mark 自己）、剪贴板图片、权限、项目文件夹、自己的进程号 ownPid、按住说话的键 pushKey 与听到的字 heard；只有后台版本的拿键盘 takeKeyboard、选中即冻结 freeze / keepFrozen（确认时写底图、细节图与必要时的全貌图，放弃用 dropFrozen）、概览图 renderOverview、框内元素 elementsIn、开始与停止听写 listen / stopListening（只在本机识别）。界面与系统层的唯一契约。
- os.native.ts 真实实现的绑定：取 os/ crate 生成的 MarkOS 模块，类型与 os.ts 逐项对照，导出 os 与 osAsync。
- [os/](os/CLAUDE.md) Rust 系统层 mark-os：macOS（AX、ScreenCaptureKit、Vision、剪贴板）与 Windows（UIA、截图、OCR、剪贴板）各一份，项目文件夹跨平台。
- os.mock.ts 内存替身：一块带嵌套元素的假屏幕、内存里的项目文件夹、假剪贴板图片与假的冻结截图暂存；授权可只给几项（其余算开着），按住说话的键可指明是 ⌃ 还是 fn（界面问的正是那个键才算按着）；写批注、冻结与写图（记着写过的底图，changedScene 时当窗口变了）、画概览、删批注、拿键盘、拍改后图（windowGone 时找不回窗口）、换根目录、搬组与选文件夹（nextFolder 设好「用户」选的路径）记入 mock.journal；只列当前根目录下的组，iCloud 云盘（syncedDocuments 时还有桌面、文稿）下算云盘。预览与测试都用它。
- system.ts 接缝：os()（同步：权限、指针、项目文件夹与换根目录）与 osAsync()（后台：悬停、截图、冻结截图、框内元素、识字与屏上文字排布、剪贴板图片、拿键盘、选文件夹），install() 由入口装上实现，asyncOf 给替身包 Promise。
- geometry.ts 纯几何：把手尺寸 HANDLE / SLOT / PILL / OPEN、朝有空的一侧展开 openSide、审阅下拉的上下摆放 dropAt、拖动跟手、磁吸（离桌面外沿 MAGNET 内连续吸过去并变成细条，角上贴角、对角有滞后，两屏相接的边不吸：pullOf / pulled / settle）、贴边收细条、展开朝向带滞后（sideOf：右边放不下才朝左，回到朝右要多空出 HOP_HYST）、拉回、就地输入的摆放（框下边外侧、上边外侧、几乎整屏时框内右下角）与夹紧、手势提示让开正在选的东西 hintOnTop、面板摆放、元素名小签的位置（只用可见区）、外扩 grow 与外框 bound。
- textsel.ts 框文字的选字规则（纯函数）：按阅读顺序排行、指针落在哪个字的分界、从一个字到另一个字选中的字与每行一段高亮。
- dock.ts 把手的位置状态：影子（带平滑速度，供拉伸；带磁吸几成；从展开起拖时按 spring-soft 逐帧收起的 fold；带滞后的展开朝向 side，换边计数 mark.hops）、落定动画、落定计数 settled（晃一下或压扁）、贴边、展开朝向、窗口预留、持久化、拖动采样。
- self.ts Mark 自己的组件树：part() 给部件登记名字，selfAt() 按指针给出 Mark 的部件链（组件名，开发版带「文件:行」）。系统层跳过 Mark 的窗口，Mark 的界面由它解析。
- sources.mjs 生成 sources.json：部件名 → 「文件:行」，按 part("名字", …) 的调用行；--check 只核对。package / verify 运行，台账 mark-self 探针核对。
- sources.json 生成物，进库：NSH 运行时的调用栈只到 bundle.js，源码位置只能在构建前算好。
- pick.ts 拾取状态机：不激活 Mark，开始时重查辅助功能授权 access；一套手势（单击选元素、拖动框区域、⌥ 单击记位置，⇧ 单击把元素加进开着的这一条（adding 时输入框开着也接着悬停，再点去掉，targets）、⌘ 拖动「把它挪到这里」（moveTo：拖起的元素、松手处与那里的元素，不写字也能记），文字开关 textOn 开着时拖动框文字：后台预读指针下那扇窗口的字，拖动中按字高亮 selecting，松手即开输入框，没框到字时框旁 whisper 说没读到并可 asArea 改成框区域）、撤销 undo、悬停链（先问 self，再问系统层；至多一个在途，最新者胜；热区 stickiness：指针在当前元素外扩 M.slop 内不换到旁边或外层，新元素停够 M.dwell 或进得够深才换，读到空不收起；悬停没跟上或不是在点下处读到的，单击重新取点下元素，否则选看到的高亮；调粗过的粒度才沿用）、粒度、框选、草稿（选中即冻结现场）、确认写入（带位置说明 place）；元素、区域与点不写字不记（空回车只在输入框里提醒 nudge），Esc 连同冻结的截图丢掉；指向 Mark 自己的记为 change-software。
- scene.ts 拾取的现场：选中那一刻冻结整屏（catchScene），区域同时读框里的字与元素（readScene），元素读它上面的字（readElement：界面树的值，没有再识字），确认后写图并补写这一条、重画概览（keepScene），放弃即释放（dropScene）。
- overview.ts 交接图的取舍：同一扇窗口（应用、标题、位置大小都一样）的几条共用 shots/overview-<k>.png（windowKey、overviewFor、marksOf：合成的一条每个元素一个框 3a / 3b…，挪动的一条带箭头；partLetter）；范围小（不到窗口四分之一或长边不到 400pt）才要细节图（needsCrop）；框与同窗口的框嵌套或重叠六成以上另写全貌图（crowded）；redraw 按现有条目排队重画概览；imageTokens 估一张图占多少 token。
- projects.ts 项目即文件夹：列表、当前项目（复制当前组即合上，下一条进新组；根目录搬家时跟着换）、新建、改名、打开、复制提示词、改删批注（删后重画那扇窗口的概览）、后台补写一条 amend、粘贴图片进 shots/（后台读剪贴板），一张图自成一条（kind image）；这次记下的条目栈 lastMade / undoLast。
- importer.ts 一次性把 NSH Storage 里 0.3 版的项目导入为文件夹，旧键保留；0.3 版记录的形状也在这里。
- guard.ts 拾取层看门狗的界面一半：盖满整屏的层（拾取层、拖把手的影子层）开着时每 250ms 向系统层报平安（overlayBeat），关上时报 false；返回值说刚被救过就退出拾取并说一句。真正兜底的是系统层的看门狗，不靠界面活着。
- talk.ts 按住说话：只在拾取中每 40ms 读一次键，设置里选的键（默认 ⌃，Windows Ctrl；macOS 可选 fn）单独按住 M.talkHold 开始听，听写语言按设置排前面，没有输入框先像单击一样选中；听到的字接进输入框（joinSpoken），松开收尾；组合键、Esc、换草稿作废；没授权时输入框上写原因（talk 信号）。选 ⌃ 的理由写在文件头。
- ui.ts 提示条、面板开关（可带要指到的那条）、审阅下拉开关与正在改的那条，固定的应用内快捷键 UNDO（撤销）与 PREFS（设置 ⌘,）。
- prefs.ts 设置的状态与规则（不画界面）：开始标注的快捷键、按住说话 ⌃ / fn、听写语言，存在 Storage "mark.settings"，读时认不得或冲突的项回到默认；设置窗口开关（已开着就提到最前）；录快捷键（recording、takeStroke：冲突写原因接着录，Esc 作废）；strokeOf 按物理键位把按键写成快捷键、canonical 规范写法、conflictOf（单按一个键、只带 ⇧、Mark 自己的 ⌘Z ⌘V ⌘,、系统常用键，Windows 的 Win 组合）；armStart 按设置注册系统级的开始标注，改了即换、录制中让出来，被占用时 startTaken 写一句；loginItem 开机启动的读写（预览换成替身）。根目录不在这里（root.ts）。
- hop.ts 把手换边一跳（皮克斯式：预备压扁、笔沿弧跳过抓手并在空中拉长、抓手晚一点滑过去、落地压扁至多回弹一次）：springAt（弹簧解析解）、slotX / hopDistance（收起的把手里笔与抓手的位置）、hopPose（某一刻的样子，纯函数）、Hop（进度账本：从静止起跳要预备，半空中折返从当下接着走）、createHop（原生动画值，进度采样成关键帧一次交给原生；减少动效时交叉淡入）。只给拖动的影子，外框不动。
- root.ts 换批注文件夹（根目录）：changeRoot 开系统的选文件夹窗口（可新建文件夹）→ 选在云盘里（cloudPlace）先提醒、可仍然使用 → 原来有组时问一次搬过去 / 只换位置 → setRoot 写进设置（之后启动时的旧根目录搬家不再动它）→ moveProjects 搬组（改名或复制核对后删旧，同名的留在原处并写原因）→ 当前组跟着换。rootAsk 是要问的那句，choosingFolder 时面板失焦不收，tilde 把主目录缩成 ~。
- after.ts 改后图：beforeOf（改前图与它覆盖的范围：细节图、全貌图或概览图）、reshootProject（每条按应用包名与窗口标题找回窗口，单独截下与改前同一块，写 shots/NNN-after.png 记进这条；找不回的写原因）、projectOfLink / openLink（mark://reshoot?project=<已有的组>，不认任意路径）、reshootAndShow（拍完提示并打开这个组的面板）。
- prompt.ts reshootLink 拼 mark://reshoot 链接；describe 认得合成的一条（几个元素）与挪动（X → Y）；folderPrompt 生成复制给 Agent 的短提示词（先看概览图，编号对应条目，注明细节图时再打开；先按可搜文字与标识 grep；图与文字冲突以图为准；按编号回报改了哪个文件，再打开 mark://reshoot 链接让 Mark 拍改后图对照），改 Mark 本身的批注单独列出组件与「文件:行」。describe 生成目标描述，placeOf 生成位置说明（应用、窗口、方位、pt 与百分比）。
- design.tsx 唯一的视觉入口：读 design/tokens.json，给出颜色、字体、圆角、阴影、尺寸、时长、三种弹簧、交互状态表 STATE，纸面与玻璃珠材质，以及组件 Icon、ToolButton（全部状态）、Toggle、Group、Separator、Tip（自绘提示）、Notice（提醒条：权限等）、Badge（一行等宽数字，超过 99 写 99+，宽按字数算、字多了横向变长）、CountBadge（记下一条时胀一下）、Button、Label。
- Handle.tsx 把手：收起是一颗玻璃药丸（抓手、朱红「标注」、件数；角标左边缘钉在图标右边缘，只往外长）；悬停朝有空的一侧弹开，抓手那端不动：标注 文字 | 交出去 新建组 历史 撤销 ⌄（审阅）；离开稍等再收，审阅下拉开着时与它算一处。自绘提示带快捷键，没有系统菜单。贴边细条落定时压扁一下，角上时贴墙的角不圆；Morph 是被边缘吸住时从胶囊渐变成细条的影子。拖动的影子（Pill 的 hop）换展开朝向时笔与抓手跳一下（hop.ts），外框照旧跟手。展开时拖走：影子收起，落定后不立刻展开（离开再回来或挪一下停够才展开）。拾取中只有按钮接指针，抓手与空白透给拾取层，可被批注。
- Stage.tsx 每块屏一扇透明拾取层（合成一条的每个元素一个框与字母、⌘ 拖动与挪动的一条画箭头 Arrow、记下后的编号带 3a 与箭头；不激活 Mark 的面板，显式 focusable，focus 后请系统层把它定为键盘窗口；可见区变化不重建）：高亮与名称条（在元素间按 spring-hover 弹簧滑过去，可中途改道；减少动效时只淡一下）、框、编号、框文字的逐行高亮与框旁一句话（正在识别、没读到并给「改成框区域」）、拖动影子（顺着速度拉长、落定回弹；从展开起拖时逐帧收起 GhostPill；离桌面外沿近时画 Morph 吸过去变细条，落定接着变成细条）、落定动画、手势提示（只在拾取中）。按住 ⌥ 变十字光标。按住 ⌥ 时指针处出点与会记下的坐标、提示里 ⌥ 一项亮起；没开辅助功能时提示上多一条提醒（点它去设置）。名称条与提示都避开菜单栏和程序坞。
- Review.tsx 审阅下拉：把手下方（贴底时上方）列出当前组，新的在上，顶行右边的齿轮打开设置；悬停一行可改字、删除（点两次），点一行打开文件夹页并指到那条；长组露 6 行可滚，底部打开文件夹页，多行批注在行里用 ↵ 标出换行。不激活 Mark 的面板：打开即拿键盘，前台仍是原应用。Esc、失焦、指针离开把手与下拉都收。数据全走 projects.ts。
- Composer.tsx 就地输入框：目标描述、读文字、原文、批注与确认；按住说话时顶上一行换成「正在听」与波形，没听成写原因。回车记下、⇧回车换行，长到 8 行为止再滚动；空回车时占位字换成「先写一句」并描朱红边。粘贴图片即记下这条、图存成 NNN-paste.png，输入框留着并标出已附几张。
- Settings.tsx 设置窗口（普通窗口，会激活 Mark；隐藏标题栏，纸面与面板同一套变量）：存储位置（路径、在访达中显示、更改…，换的途中的询问复用 Library 的 RootAskBox）、快捷键（开始标注的键帽可录、恢复默认、冲突与被占用写在下面；按住说话 ⌃ / fn 分段二选一）、权限（四项已开或「去开启」，窗口拿到焦点与每次打开时重查）、通用（开机启动开关，改不了写原因；听写语言）、关于（版本与构建、GitHub 源码链接、许可）。SettingsPage 给预览铺用。
- Library.tsx 项目面板：项目列表（悬停行与当前行露出复制提示词、在访达中显示）、文件夹页（从审阅下拉点进来时滚到那条并标出）、改名、删除确认、粘贴图片的缩略图、权限提示（列表与文件夹页都有）、「项目」下的批注文件夹路径（点它或「更改…」换位置，旁边在访达中显示；换的途中的提醒与询问画在下面，见 root.ts）、底部设置行（快捷键跟着设置写，右边齿轮打开设置窗口）；每条批注右边可复制、在访达中显示；文件夹页有「拍改后图」，拍过的条目改前改后并排（BeforeAfter，没拍成写原因）；文件夹页里直接 ⌘V 粘贴一张图自成一条。快捷键开始拾取时面板留着且不接指针，可被批注。
- Mark.tsx 装配点 launch()：挂全部窗口（含审阅下拉与设置窗口），先读设置，接 mark://reshoot 链接（UrlScheme，交给 after 的 openLink），启动时把旧的 ~/Documents/Mark 搬到 ~/Mark（只一次），绑 Esc（先审阅下拉、再面板；拾取中另注册系统级 Esc，两路同一次按键只算一次）、↑↓、⌘V（文件夹页）、⌘Z（撤销，非输入中）、⌘,（设置，拾取中先退出拾取）、开始标注（设置里可改，默认 ⌥⌘M / Ctrl+Alt+M，应用内与系统级都跟着换；shortcut 为 false 时不注册系统级的）；录快捷键时应用内快捷键都把按键交给录制（appKey），Esc 只取消录制；macOS 应用菜单（标准菜单加「设置…」），托盘（开始批注、项目、设置…、退出），启动迁移。
- App.tsx 正式入口：install(os.native) 后 launch()。
- Preview.tsx 预览与测试入口：装替身；preview.showcase 把全部部件铺进一扇窗供截图，preview.say 让输入框一出现就写好一句，preview.items 另建一组 N 条看件数角标，preview.permissions 假装几项授权，preview.settings 启动即开设置（showcase 里画在窗中央），开机启动换成存在 Storage 的替身（preview.loginFails 时改不了）。
- Probe.tsx 真机验收入口（只给 proof/ 用）：看门狗验收的组合键（让界面线程忙、堵住主线程）、真实系统层 + 内存项目文件夹（截图写到 /tmp/mark-proof），不注册 ⌥⌘M、不读剪贴板，启动后开始拾取一次，每一步打印 PROOF 行（只记夹具里的名字与文字）；夹具标题带「慢识字」时识字故意慢，供验收识字途中按 Esc；拍改后图用真的系统层并记下找没找到窗口。
- [proof/](proof/CLAUDE.md) 夹具上的真机验收：自建一个夹具应用，只向它和 Probe 发合成输入，证明键盘、Esc、截图内容与输入框位置。
- textsel.test.ts 选字规则单测：行内从某字到某字、跨行按阅读顺序、反着拖、落在行外、没有分界时均分。
- geometry.test.ts 几何单测，含两块不同缩放的屏、手势提示让位、磁吸（单调、连续、偏差有界、角上滞后、两屏相接不吸）与展开朝向的滞后（分界上来回抖只换一次）。
- hop.test.ts 换边一跳的曲线：弹簧解析解、镜像排布、从静止起跳连续且越过至多一次、弧高与缩放有界、约 320–420ms、半空中折返屏上位置连续。
- drag.test.tsx 拖动端到端：逐帧误差（磁吸范围外为 0、范围里不超过磁吸距离）、按下时窗口不动、贴边与拉回、不松手拖近边缘逐渐变细条、展开时拖走按弹簧收起（手动时钟逐帧取宽度）与落定后的安静期、越过展开朝向的分界只跳一次（分界上抖不再跳）、真实窗口逐帧位移。
- overview.test.ts 交接图单测：同一扇窗口九条只出一张概览、编号 1–9 齐全，细节图只给小范围，九条的图加起来不到 6k token；删一条后重画概览；窗口变了或框嵌套时另写全貌图。
- multi.test.tsx 合成一条与挪动端到端：⇧ 单击加元素与去掉、字母与 targets、概览上的 1a / 1b；⌘ 拖动的箭头、松手处的元素、不写字也记、概览与全貌图带箭头终点。
- talk.test.ts 按住说话单测：按够才听、先选中再听、边说边进、接在原话后、短按与组合键不算、中途作废恢复原话、没授权写原因、Esc 关麦克风。
- hover.test.ts 悬停节流与热区单测：至多一个读屏在途、走远的结果作废；共边与里外层边上抖 1 秒高亮至多换一次，贴边进里层要停够，调粗的粒度小幅移动不丢。
- handle.test.tsx 把手第二版端到端：悬停展开与稍等收起、朝向与抓手钉住、件数角标挪位、件数 1 / 9 / 13 / 99 / 120 时角标一行（99+）且只往外长不压图标、提示延时与快捷键、没有系统菜单。
- front.test.tsx 键盘归属端到端：拾取层拿键盘而不激活 Mark、输入框出现时再要一次，没开辅助功能的提醒，按住 ⌥ 的点与坐标。
- review.test.tsx 审阅下拉端到端：打开与次序、空组、改字与删除、点一行进文件夹页、长组滚动、Esc / 点别处 / 指针离开才收、贴底放上方。
- pick.test.tsx 拾取端到端：悬停链、就地输入的位置与多行、不写字不记（提醒在输入框里）、一套手势与文字开关、框文字从某字到某字与跨行、空白处框旁提示与改成框区域、手势提示、选中即冻结与确认切图、区域的字与元素与位置说明、粘贴图片（输入框标出已附图）、撤销、Esc。
- prefs.test.ts 设置规则单测：按键按物理键位写成快捷键、规范写法、单按与只带 ⇧ 不收、Mark 自己的键与系统常用键冲突写原因、录制收下与 Esc 作废、读设置时坏的项回到默认、听写语言次序。
- settings.test.tsx 设置窗口端到端：⌘, 与两处齿轮打开、五节都在；录制中按 Mark 自己的键写冲突且不撤销、Esc 取消；设置跨启动保留且把手提示跟着换、恢复默认；⌃ / fn 与听写语言持久；缺的授权「去开启」打开对应系统设置；开机启动开关与改不了的原因；更改存储位置走同一套流程。录制框收按键（onKeyDown）无头测不到，见 prefs.test.ts。
- library.test.tsx 项目面板端到端：新建改名、打开、复制提示词、改删、粘贴图片、继续添加、Esc。
- self.test.tsx 自标注端到端：点把手（含撤销按钮）、面板里的一行或审阅下拉里的一条，取到部件与源码行，截图保留 Mark，提示词单列。
- root.test.tsx 换批注文件夹端到端：搬过去（组与当前组都到新位置）、只换位置、iCloud 云盘与同步中的文稿先提醒（仍然使用 / 重新选 / 取消）、取消选择不变、在访达中显示。
- after.test.tsx 改后图端到端：链接拍图、改前改后并排、窗口关了逐条写原因、认不得的链接不拍、面板按钮。
- prompt.test.ts 提示词单测：外部批注与改 Mark 本身的批注分开列，先看全貌图；位置说明的方位、pt 与百分比。
- importer.test.tsx 旧数据导入。
- shots.test.tsx 在 macOS 真实窗口生成 shots/：只用指针、只点 Mark 自己的预览窗口，不按键。
- nsh.json 应用版本、openUrl 只许 https（设置里的源码链接）、macOS 菜单栏应用（accessory）与屏幕录制、麦克风、语音识别的说明、窗口种类（含 overlay）、fs.read 默认根目录 ~/Mark（缩略图），schemes 认 mark://（拍改后图的链接），"rust": "os" 接入系统层 crate。
- tsconfig.json 继承 NSH 类型配置，可导入 design/tokens.json。
- [icons/](icons/CLAUDE.md) 应用与工具图标。
- [shots/](shots/CLAUDE.md) 各状态的真实窗口截图。
- verify.sh 视觉值守卫（probes/mark-tokens.mjs）、类型检查、无头测试、真实窗口拖动测量与截图。
- package.sh 打包本机 Mark.app：单一进程，mark-os 链进应用；用 Apple Development 稳定签名，授权不随构建失效。
- README.md 操作、数据、权限与开发。
- .gitignore 排除本机缓存和构建目录。

依赖方向：App / Preview / Probe → Mark → Settings / Handle / Stage / Library / Review / Composer → talk / after / root → pick → scene / dock / projects / self → overview / geometry / hop / prompt / prefs → ui → system → os。Settings 借 Library 的 RootAskBox；prefs 只认 ui 与 NSH，不碰系统层。Review 另借 Handle 的停留计时（holdHandle / collapseSoon），Handle 不认识 Review，只经 ui 的信号开关它。只有 App.tsx 与 Probe.tsx 认识 os.native.ts，只有 Preview.tsx、Probe.tsx（借内存项目文件夹）与测试认识 os.mock.ts。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
