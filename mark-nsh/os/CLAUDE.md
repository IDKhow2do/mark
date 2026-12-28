# os · Mark 的系统层（Rust crate mark-os）
[上一级](../CLAUDE.md)

实现 ../os.ts 的 MarkOS / MarkOSAsync。macOS 与 Windows 各一份，函数签名相同，由 lib.rs 按 cfg 选用。

- Cargo.toml 包 mark-os，独立 workspace。特性 nsh（默认开）引入 nsh-core 并导出 JS 模块；关掉后是纯 Rust 库。
- rustfmt.toml 与 kernel/ 相同：行宽 140。
- src/lib.rs 门面：Error、Result、平台分派、PNG 目标路径校验、source_dir（开发版的 Mark 源码目录）、freeze / keep_frozen / drop_frozen（选中即冻结、确认写图、放弃释放）、render_overview（概览图）、reshoot（改后图）、choose_folder（系统的选文件夹窗口，主线程）与 cloud_place（会被云盘同步的位置）、elements_in、text_layout（屏上文字排布，每行带逐字分界）、take_keyboard、delete_shot（删一张没被引用的图）、update_signer（更新前核对签名，NSH 模块里是 updateSignerAsync）、截图 snap_screen / write_png / copy_png / save_as（NSH 模块里 snipDir 在 NSH 缓存目录下，saveAsAsync 在主线程开窗口）、按住说话 push_key / listen / heard / stop_listening，以及 NSH 模块 MarkOS（含 ownPid、listenAsync、stopListeningAsync）（同步函数 + `*Async` 后台版本；takeKeyboardAsync 经 run_on_main_thread 在主线程上做）。
- src/frozen.rs 跨平台的冻结暂存（至多 4 份，按编号 hold / take / forget）、全局 pt → 图上像素、缩到长边、Image 与画布：细朱红框（外侧白边）、点下处的圈、箭头与点阵编号牌（牌放框外左上方，放不下换边，牌与牌不相压）、两图差多少 scene_diff（48×48 格里变了的格子占几成，超过 SCENE_CHANGED 一成算换了画面）、旧底图还能不能给这一条用 same_scene（整幅不过一成，框里的 near_diff 不过 BOX_CHANGED（框里要是选中那一刻的样子，还在出字的对话多一行也算变），框周围、整扇窗口不过 NEAR_CHANGED：有东西的格子里变了几成，白板拖动、缩放都算变了，浅色悬停高亮与光标不算），切图与盒式缩小。带单元测试。
- src/shots.rs 交给 Agent 的图怎么出：keep（确认时拿画面和这扇窗口已有的底图 window-<k>.png 比（same_scene，框指的地方在底图上也得是原样），对上就沿用，对不上（换了页面）写新底图另起一张；没底图或对上的那张 crowded 才写这条的全貌图；给了路径才写细节图，长边 ≤ 1024，切出纯色就改切周围 400×300 并画框）、render（底图上画各条的框与编号成 overview-<k>.png，1× 逻辑点、长边 ≤ 1568）、reshoot（按包名与标题找回窗口，改前那一块跟着窗口挪（moved），按改前图的像素密度写 NNN-after.png）。取像素交给平台模块。
- src/types.rs 与 os.ts 一一对应的数据类型（Line 可带逐字分界 cuts；App.named 把通用宿主的进程名换成包的显示名或窗口标题，原名留在 process）（serde camelCase，nsh 特性下派生 JsObject / PropEnum），含 Element 的 component / source 与 Intent，Keep / Kept / Overview / OverviewMark / OverviewRef（Item.overview 记它画在第几张概览上）、Permissions（四项：辅助功能、屏幕录制、麦克风、语音识别）与 PermissionKind、TalkKey（按住说话用 ⌃ 还是 fn）、PushKey / Heard（按住说话）、Snap（截下的一屏：范围、倍数、原图、打码底图与它的缩放）、MoveTo 与 Item / Draft 的 targets（⇧ 单击合成的几个元素）、move_to（⌘ 拖动挪到哪）、ocr（text 是截图识别的），Keep.marks（全貌图画法与概览一致），Rect 几何辅助；Item 的 after（改后图：shot、before、missing）与 Reshoot（拍改后图的入参）。
- src/fs.rs 纯 Rust 项目文件夹：根目录设置（默认 ~/Mark；setRoot 写进设置后 migrate 不再动它；migrate 把旧的 ~/Documents/Mark 搬过来，同卷改名、跨卷复制核对后删旧的；move_projects 换根目录时用同一套 move_dir 逐组搬，同名的留在原处并写原因，两个根目录互相包含时拒绝）、cloud_place（iCloud 云盘、各家云盘只说家名、同步中的桌面与文稿）、项目、编号、原子写 item JSON 与 mark.md（顶部列应用与 bundle、各张概览图；每条按原话、可搜文字（至多 300 字；截图识别出来的 Item.ocr 改叫「识别的字」，有这种时顶部说一句可能认错、以图为准）、标识（角色、名字、标识、DOM id 与 class；合成的一条逐个列 3a、3b…）、挪动（把 X 挪到 Y，松手处的窗口内 pt）、位置、图排，不写进程号、显示器、全局坐标与时间；改 Mark 本身的批注单列一节，带组件、文件:行与源码目录）、删掉一扇窗口的最后一条时连同它的底图与概览图、安全名字；粘贴图的编号 pasted_number（NNN-paste-k.png 是 #k），mark.md 的说明里「[图片 #k]」写成指向那张图的链接（link_images），delete_shot 只删 shots/ 下没被引用的 png。带单元测试；每条拍过改后图时另写一行「改后」（图与对照的改前图，或没拍成的原因），改后图路径同样只能在项目里。
- src/snip.rs 截图（类似 PixPin）的暂存与像素：prepare（每次运行第一次清掉上次留下的截屏与钉图，每次截图清掉上一张截屏）、snap（截下一整块屏的原分辨率 PNG 与 1/14 的打码底图）、write_png（先写 .png.part 再换名）、png_size。标注与导出在界面层（ink.ts），这里只出像素。带单元测试。
- src/update.rs 应用内更新在 macOS 上的最后一道关：NSH 数据目录 updates/ 下最新的一份下好的包（newest_download：整包 download-<sha256>、增量 delta-<sha256>.tar）解到临时目录，用系统的 codesign 验新 app 满足正在跑的 Mark 的指定要求（designated_requirement / satisfies）；正在跑的是 ad hoc 签名、开发运行或核对不了时都拒绝，原因以「请从源码构建更新」结尾。Windows 不验。带单元测试（ad hoc 签的另一个构建满足不了要求）。
- src/mac/mod.rs macOS 平台函数：权限（四项；ad hoc 签名且未获授权时先用 tccutil 清掉旧构建遗留的 cdhash TCC 条目再登记，麦克风与语音识别没定时先弹系统询问，定过了才开系统设置页）、指针、读屏、框内元素、截图、冻结与切图、识字、剪贴板、按住说话（speech）、在访达显示、choose_folder（NSOpenPanel：只选文件夹、可新建，摆在面板之上）、cloud_place（另问系统「桌面」「文稿」是否在同步：NSURLIsUbiquitousItemKey 或文件提供者的扩展属性）、copy_png（把一张 PNG 放进剪贴板）、save_as（NSSavePanel：带默认文件名、可新建文件夹，摆在截图层之上，补 .png）、take_keyboard（找到盖在给定范围上的 Mark 拾取层面板，becomesKeyOnlyIfNeeded 改为否并 makeKey，不激活应用）。
- src/mac/still.rs 选中即冻结：Still 存原分辨率整屏（window 另把找回的一扇窗口包成 Still）；covered / pixels、region（CoreGraphics 切一块并缩到给定像素，得 RGBA）、write_png / read_png（ImageIO）。写哪几张图归 shots。
- src/mac/screen.rs CG 窗口列表（按层级排前后：桌面小组件赢不了盖在上面的应用窗口，通知横幅在最前）、显示器（2 s 缓存）、应用信息（10 s 缓存）、Chromium 判定。
- src/mac/ax.rs Accessibility 读取：一次 IPC 取 13 个属性、子元素、窗口列表、选区，按 pid 打开 Chromium/Electron 网页树。只按 pid 问别的应用，不在系统级元素上做命中（会命中 Mark 自己盖在上面的窗口，同一进程里辅助功能直接在后台线程调进 NSH 的界面）。
- src/mac/watchdog.rs 拾取层看门狗，不靠 JS：界面 1.5 秒不报平安、按 Esc 0.6 秒后层还在、NSH 界面代码 panic 时，在主队列上让本进程盖满整屏的窗口不接鼠标并收起；主队列 1 秒不接这个活、层开着时主线程 2 秒不回应、或收起后界面 3 秒仍不报，记日志后直接退出进程（正式的 Mark 请系统稍后重开）。Esc 在本进程里看（主线程活着时），已有输入监控授权时另开线程全局只听。block_main_for_test 只在 MARK_WATCHDOG_TEST=1 时生效。
- src/mac/hit.rs hitTest：跳过 Mark 的窗口与整屏透明层（Dock、弹横幅时的通知中心），节点缓存（缓存命中不计入 IPC 预算，预算 20 ms 从 element_at 返回后起算且超预算可回落旧缓存；element_at 落空时回落匹配窗口；命中的缓存句柄若因列表重挂载或滚动失效，先局部失效父容器子列表再重试，避免退回整扇 AXWindow；滚动区 AXScrollArea 裁剪离屏外框）、链上溯到窗口、慢应用熔断（只在 AX 超时 0.1 s 时；慢而不超时的应用照样给元素）。elements_in：框中心下那扇窗里完整落在框内的元素，广度优先，至多 20 个、限时 150 ms。带单测。
- src/mac/capture.rs ScreenCaptureKit 单帧截图 whole（整块屏，默认排除 Mark 进程，includeSelf 只排除全屏拾取层）、window（按包名与标题找第 0 层的窗口，单独截、不带阴影）、grab 裁切、ImageIO 原子写 PNG。
- src/mac/speech.rs 按住说话：push_key 读选定的键（⌃ 或 fn）是否单独按着（CoreGraphics 事件源状态，不要授权）；listen 要语音识别与麦克风授权（没定时弹系统框），AVAudioEngine 收音、SFSpeechRecognizer 只在本机识别（zh-CN，本机不支持换 en-US），heard 给边说边出的字与响度，stop_listening 等最终结果；microphone_status / speech_status 只查不弹，ask_microphone / ask_speech 没定时弹系统询问（设置里点「去开启」才调）。类按名字从运行时取，不另加绑定 crate。
- src/mac/ocr.rs Vision 识字（中简、中繁、英），行框换回全局 pt；layout 另问每个字的框，得出单调的逐字分界 cuts（拿不准的按两边均分）。
- src/mac/clipboard.rs NSPasteboard 的 PNG / TIFF / 文件 URL → PNG；copy_png 把一张 PNG 写进剪贴板（只在用户复制截图或钉图时）。
- src/mac/tests.rs 无授权也能跑的 macOS 测试；缺授权的用例打印原因后跳过。含冻结后切图：全貌带朱红框、局部为原分辨率、用过即释放；截图截下整块屏为原分辨率并写出打码底图；假窗口列表验证前后次序。
- src/win/mod.rs Windows 平台函数、显示器枚举、物理像素与逻辑点换算；choose_folder（IFileOpenDialog + FOS_PICKFOLDERS）、cloud_place（OneDrive）；take_keyboard 交给 NSH，elements_in 暂为空；push_key 认 Ctrl（选了 fn 时恒为没按），四项授权恒为 true，听写未做（listen 明确报错），截图的复制与另存为未做（明确报错，界面上说一句）。只经 cargo check；拍改后图未做（window 明确报错）。
- src/win/uia.rs UI Automation：CacheRequest + ElementFromPointBuildCache + ControlViewWalker，短超时；被 Mark 盖住时沿 Z 序找下面的窗口再往下找元素；TextPattern 选区。
- src/win/shot.rs BitBlt 截图（WDA_EXCLUDEFROMCAPTURE 暂时排除 Mark 窗口，includeSelf 只排除全屏拾取层）、冻结整屏与 covered / pixels / region / write_png / read_png（像素运算走 frozen，png crate 编解码）、Windows.Media.Ocr、剪贴板图片。
- examples/probe.rs 人工探针：hit / watch / bench / selection / read / capture / clip，结果打印为 JSON。

依赖方向：lib → types、fs、frozen、shots、snip、update、platform（mac 或 win）。snip → platform（冻结整屏、切图缩小、写 PNG）。update 只用 std 与系统自带的 codesign、tar。shots → frozen、platform。mac 另借 update 判定本机 ad hoc .app 签名；mac/win 其余只依赖 types、frozen 和 lib 的 Error。fs 与 frozen 不碰平台 API（frozen 只暂存平台的 Still）。

## NSH ↔ Rust（NSH 0.10.1）

- ../nsh.json 写 `"rust": "os"`。`nsh check` 先 cargo check 这个 crate，再跑 tsc；`nsh test` 跑它的 cargo test。
- crate 根的 `#[native_module("mark-os")]` 函数登记 `MarkOS`。`#[module]` 把 impl 里的 snake_case 函数导出为 camelCase。
- TS 端 `import { MarkOS } from "mark-os"`，声明生成在 ../.nsh/types/mark-os.d.ts。../os.native.ts 把它核对成 os.ts 的接口。
- 同步 fn 在 JS 调用内执行。`async fn` 返回 Promise，内部用 `blocking` 把活放到 tokio 阻塞线程池。
- `Err` 抛出（或 reject）Display 文本。末尾的 Option 参数在 TS 里是可选参数。Option 字段缺席时不出现在对象里。

## 界面怎么调（丝滑）

- pointer() 是一次 CGEvent 读取，约 0.001 ms，可每帧调。
- hitTest 用 osAsync.hitTest，同一时刻只留一个在途请求；新指针位置等上一个返回再发。实测 p50 约 1–2 ms，p95 6–16 ms，首个应用首次约 60–160 ms。
- capture、freeze、keepFrozen、elementsIn、readText、clipboardImage、selectedText 一律用 osAsync，不要在界面线程同步调。首次 OCR 要准备 Vision 模型，可能要几十秒。
- 截图在选中那一刻 freeze（不是确认后 capture）：之后输入框出现、焦点与前台变化都不影响画面。确认 keepFrozen，放弃 dropFrozen。
- takeKeyboard 只有后台版本：AppKit 的窗口操作必须在主线程，NSH 的引擎线程不是主线程。
- hitTest 跳过 Mark 自己的全部窗口，给出下面的他人界面；Mark 的界面由界面层的组件树（self.ts）解析。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
