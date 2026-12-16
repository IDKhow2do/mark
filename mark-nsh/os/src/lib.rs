// [INPUT]: 依赖 types 的数据形状、fs 的项目文件夹、frozen 的冻结暂存、shots 的写图与概览、snip 的截图暂存与落盘、update 的更新签名核对、mac / win 的系统能力；开启 nsh 特性时依赖 nsh-core 的模块宏。
// [OUTPUT]: 提供 Rust 门面函数（permissions、hit_test、capture、freeze / keep_frozen / drop_frozen、render_overview、reshoot（改后图）、elements_in、read_text、
//           clipboard_image、snap_screen / write_png / copy_png / save_as（截图与钉图）、source_dir、take_keyboard、push_key / listen / heard / stop_listening（按住说话）、choose_folder / cloud_place（换根目录）、overlay_beat（拾取层看门狗）、update_signer（更新前核对签名）…，
//           探针与测试直接调用），Error / Result，以及 nsh 特性下导出给 TSX 的 "mark-os" 模块 MarkOS
//           （同步函数 + *_async 后台版本；拿键盘与选文件夹只有 async，经 run_on_main_thread 在主线程上做）。
// [POS]: mark-os 的入口与 NSH 边界。TSX 经 os.native.ts 拿到 MarkOS，函数一一对应 os.ts 的 MarkOS 接口。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

pub mod frozen;
pub mod fs;
pub mod shots;
pub mod snip;
pub mod types;
pub mod update;

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as platform;

#[cfg(windows)]
mod win;
#[cfg(windows)]
use win as platform;

use std::path::Path;

use types::{
    Element, Heard, Keep, Kept, Overview, PermissionKind, Permissions, Point, PushKey, Rect, Reshoot, Shot, Snap, TalkKey, Target, TextRead,
};

// ============================================================================
//  错误：一句给人看的话。经 NSH 变成 JS 异常的 message
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error(String);

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(message: impl Into<String>) -> Self {
        Error(message.into())
    }

    pub(crate) fn io(what: &str, path: &Path, e: std::io::Error) -> Self {
        Error(format!("{what}：{}（{e}）", path.display()))
    }

    pub(crate) fn json(e: serde_json::Error) -> Self {
        Error(format!("JSON 出错：{e}"))
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

// ============================================================================
//  Rust 门面：与 os.ts 的 MarkOS 同名同义
// ============================================================================

/// 四项授权的现状。只查，不弹框。
pub fn permissions() -> Permissions {
    platform::permissions()
}

/// 跳到系统设置的对应面板（macOS 同时登记授权请求）。
pub fn open_permission_settings(kind: PermissionKind) -> Result<()> {
    platform::open_permission_settings(kind)
}

/// 指针的全局位置。
pub fn pointer() -> Point {
    platform::pointer()
}

/// 点下位置的最深元素链，不含 Mark 自己的窗口。
pub fn hit_test(p: Point) -> Result<Target> {
    platform::hit_test(p)
}

/// 前台应用当前选中的文字。
pub fn selected_text() -> Option<TextRead> {
    platform::selected_text()
}

/// 截 rect 到 dest（绝对路径，.png）。默认不含 Mark 自己的窗口；include_self 为 true 时保留（标注 Mark 本身）。
pub fn capture(rect: Rect, dest: &str, include_self: bool) -> Result<Shot> {
    if rect.w <= 0.0 || rect.h <= 0.0 {
        return Err(Error::new("截图范围的宽高要大于 0"));
    }
    platform::capture(rect, png_destination(dest)?, include_self)
}

/// 选中那一刻：截下点 at 所在的整块屏，暂存在内存里，返回编号。默认不含 Mark 自己的窗口；include_self 时保留把手与面板。
/// 之后焦点、前台怎么变都不影响这张图。确认时 keep_frozen 切图落盘，放弃时 drop_frozen。
pub fn freeze(at: Point, include_self: bool) -> Result<u32> {
    Ok(frozen::hold(platform::freeze(at, include_self)?))
}

/// 确认时从编号 id 的冻结整屏写图（见 shots::keep）：画面对不上已有底图才写新底图、必要时带框的全貌图、小范围的局部图；之后释放它。
/// 路径都要是绝对路径的 .png。编号已丢（放弃或过期）时报错。
pub fn keep_frozen(id: u32, spec: Keep) -> Result<Kept> {
    for dest in [&spec.crop_dest, &spec.context_dest, &spec.base_dest].into_iter().flatten() {
        png_destination(dest)?;
    }
    let still = frozen::take(id).ok_or_else(|| Error::new("选中时的截图已经释放"))?;
    shots::keep(still, &spec)
}

/// 画一扇窗口的概览图：底图上按各条范围画细朱红框与编号牌（见 shots::render）。
pub fn render_overview(spec: Overview) -> Result<Shot> {
    png_destination(&spec.dest)?;
    shots::render(&spec)
}

/// 拍改后图（见 shots::reshoot）：按应用包名与窗口标题找回那扇窗口，单独截它（不受遮挡），切出改前图那一块，
/// 按改前图的像素密度写到 dest。没找到窗口返回 None。
pub fn reshoot(spec: Reshoot) -> Result<Option<Shot>> {
    png_destination(&spec.dest)?;
    shots::reshoot(&spec)
}

/// 放弃：释放编号 id 的冻结整屏。没有也不报错。
pub fn drop_frozen(id: u32) {
    frozen::forget(id)
}

/// 完整落在 rect 里的界面元素（role 与名字，至多 20 个，限时）。没有授权或读不到时为空。
pub fn elements_in(rect: Rect) -> Vec<Element> {
    if rect.w <= 0.0 || rect.h <= 0.0 {
        return Vec::new();
    }
    platform::elements_in(rect)
}

/// 图片目标必须是绝对路径的 .png；上级目录不存在就建。
fn png_destination(dest: &str) -> Result<&Path> {
    let path = Path::new(dest);
    let is_png = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("png"));
    if !path.is_absolute() || !is_png {
        return Err(Error::new(format!("图片要存到绝对路径的 .png：{dest}")));
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| Error::io("无法创建图片目录", dir, e))?;
    }
    Ok(path)
}

/// 识别 rect 里的文字：先试重合的原生选区，再用系统 OCR。
pub fn read_text(rect: Rect) -> Result<TextRead> {
    if rect.w <= 0.0 || rect.h <= 0.0 {
        return Err(Error::new("识别范围的宽高要大于 0"));
    }
    platform::read_text(rect)
}

/// rect 里屏上文字的排布：逐行文字、位置与逐字分界（macOS）。「框文字」先读整扇窗口，拖动时按字高亮、松手即得那段字。
/// 不看原生选区。Windows 暂只给行（不带分界，界面按行宽均分）。
pub fn text_layout(rect: Rect) -> Result<TextRead> {
    if rect.w <= 0.0 || rect.h <= 0.0 {
        return Err(Error::new("识别范围的宽高要大于 0"));
    }
    platform::text_layout(rect)
}

/// 剪贴板里有图片就存成 PNG 到 dest（绝对路径），返回像素尺寸；没有图片返回 None。
pub fn clipboard_image(dest: &str) -> Result<Option<Shot>> {
    let dest = png_destination(dest)?;
    platform::clipboard_image(dest)
}

/// 开发版的 Mark 源码目录（mark-nsh/）：编译时记下 crate 的位置，运行时那里还有 Mark.tsx 才算。
/// 改 Mark 本身的批注靠它告诉 Agent 去哪改；发到别的机器上的包找不到源码，返回 None。
pub fn source_dir() -> Option<String> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).parent()?;
    dir.join("Mark.tsx").is_file().then(|| dir.to_string_lossy().into_owned())
}

/// 让 Mark 盖在 frame 上的拾取层面板拿键盘，不激活 Mark（前台仍是原应用）。返回它是不是键盘窗口。主线程调用。
pub fn take_keyboard(frame: Rect) -> bool {
    platform::take_keyboard(frame)
}

/// 按住说话键（默认 macOS 为 ⌃、Windows 为 Ctrl；macOS 可选 fn）是不是单独按着。只读系统的键盘状态，不要授权。
pub fn push_key(key: TalkKey) -> PushKey {
    platform::push_key(key)
}

/// 开始听（本机识别，langs 按偏好排，本机识别不了就试下一个）。要语音识别与麦克风授权，没定时弹系统框。返回用的语言。
pub fn listen(langs: &[String]) -> Result<String> {
    platform::listen(langs)
}

/// 现在听到的字与响度；没在听时为空。
pub fn heard() -> Heard {
    platform::heard()
}

/// 停下：关麦克风，等最终结果，返回听到的字。没在听时为空。
pub fn stop_listening() -> Heard {
    platform::stop_listening()
}

/// 系统的选文件夹窗口（可新建文件夹），从 start 开始。选了返回绝对路径，取消为 None。主线程调用。
pub fn choose_folder(start: Option<&str>) -> Option<String> {
    platform::choose_folder(start)
}

/// path 落在会被云盘同步的地方时说是哪儿（iCloud 云盘、各家云盘、同步中的桌面与文稿、Windows 的 OneDrive），否则 None。
pub fn cloud_place(path: &str) -> Option<String> {
    platform::cloud_place(Path::new(path))
}

/// 界面每 250ms 报一次盖满整屏的层（拾取层、拖动影子层）还开着，关上时报 false。界面停摆时看门狗收起它、必要时退出进程，
/// 把键鼠还给用户。返回自上次报以来是否被救过（救过时界面应退出拾取）。
pub fn overlay_beat(up: bool) -> bool {
    platform::overlay_beat(up)
}

/// 验收用：堵住主线程 ms 毫秒，看看门狗是否退出进程。只在 MARK_WATCHDOG_TEST=1 时生效，否则什么都不做返回 false。
pub fn block_main_for_test(ms: u32) -> bool {
    platform::block_main_for_test(ms)
}

/// 下好的更新能不能装（macOS 验新 app 满足正在跑的 Mark 的签名要求，见 update.rs）：None 可以装，Some 是不能装的原因。
pub fn update_signer(app_id: &str) -> Option<String> {
    update::update_signer(app_id)
}

/// 截图：截下点 at 所在的整块屏（不含 Mark 自己的窗口），原图与打码底图写进 dir（见 snip::snap）。
pub fn snap_screen(at: Point, dir: &str) -> Result<Snap> {
    snip::snap(at, Path::new(dir))
}

/// 界面画好的 PNG 字节写到 dest（绝对路径的 .png，原子写）。
pub fn write_png(bytes: &[u8], dest: &str) -> Result<Shot> {
    snip::write_png(bytes, png_destination(dest)?)
}

/// 把 path 那张 PNG 放上剪贴板（截图与钉图的复制）。只在用户点复制时调用。
pub fn copy_png(path: &str) -> Result<()> {
    let p = Path::new(path);
    if !p.is_file() {
        return Err(Error::new(format!("找不到要复制的图：{path}")));
    }
    platform::copy_png(p)
}

/// 系统的另存为窗口，文件名先填 name；取消为 None。主线程调用。
pub fn save_as(name: &str) -> Result<Option<String>> {
    platform::save_as(name)
}

/// 在访达 / 资源管理器里显示这个路径。
pub fn reveal(path: &str) -> Result<()> {
    let p = Path::new(path);
    if !p.exists() {
        return Err(Error::new(format!("找不到：{path}")));
    }
    platform::reveal(p)
}

// ============================================================================
//  其他平台：只有项目文件夹可用，系统能力明确报错
// ============================================================================

#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    use super::*;
    const NO: &str = "Mark 的系统层只支持 macOS 与 Windows";
    pub fn permissions() -> Permissions {
        Permissions::default()
    }
    pub fn open_permission_settings(_: PermissionKind) -> Result<()> {
        Err(Error::new(NO))
    }
    pub fn pointer() -> Point {
        Point::default()
    }
    pub fn hit_test(_: Point) -> Result<Target> {
        Err(Error::new(NO))
    }
    pub fn selected_text() -> Option<TextRead> {
        None
    }
    pub fn capture(_: Rect, _: &Path, _: bool) -> Result<Shot> {
        Err(Error::new(NO))
    }
    pub fn read_text(_: Rect) -> Result<TextRead> {
        Err(Error::new(NO))
    }
    pub fn text_layout(_: Rect) -> Result<TextRead> {
        Err(Error::new(NO))
    }
    pub fn clipboard_image(_: &Path) -> Result<Option<Shot>> {
        Err(Error::new(NO))
    }
    pub fn reveal(_: &Path) -> Result<()> {
        Err(Error::new(NO))
    }
    pub fn take_keyboard(_: Rect) -> bool {
        false
    }
    pub fn choose_folder(_: Option<&str>) -> Option<String> {
        None
    }
    pub fn copy_png(_: &Path) -> Result<()> {
        Err(Error::new(NO))
    }
    pub fn save_as(_: &str) -> Result<Option<String>> {
        Err(Error::new(NO))
    }
    pub fn cloud_place(_: &Path) -> Option<String> {
        None
    }
    pub fn overlay_beat(_: bool) -> bool {
        false
    }
    pub fn block_main_for_test(_: u32) -> bool {
        false
    }
    pub struct Still;
    pub fn freeze(_: Point, _: bool) -> Result<Still> {
        Err(Error::new(NO))
    }
    pub fn covered(_: &Still) -> Rect {
        Rect::default()
    }
    pub fn pixels(_: &Still) -> (usize, usize) {
        (0, 0)
    }
    pub fn region(_: &Still, _: Rect, _: usize, _: usize) -> Result<crate::frozen::Image> {
        Err(Error::new(NO))
    }
    pub fn write_png(_: &crate::frozen::Image, _: &Path) -> Result<()> {
        Err(Error::new(NO))
    }
    pub fn read_png(_: &Path) -> Result<crate::frozen::Image> {
        Err(Error::new(NO))
    }
    pub fn window(_: &str, _: &str) -> Result<Option<Still>> {
        Err(Error::new(NO))
    }
    pub fn elements_in(_: Rect) -> Vec<Element> {
        Vec::new()
    }
    pub fn push_key(_: TalkKey) -> PushKey {
        PushKey::default()
    }
    pub fn listen(_: &[String]) -> Result<String> {
        Err(Error::new(NO))
    }
    pub fn heard() -> Heard {
        Heard::default()
    }
    pub fn stop_listening() -> Heard {
        Heard::default()
    }
}

// ============================================================================
//  NSH 边界：TSX 里 `import { MarkOS } from "mark-os"`，由 os.native.ts 包成 os.ts 的形状
// ============================================================================
//
// 同步函数在 JS 调用里直接执行并返回值；*_async 版本是 async fn，经 nsh_core 的 blocking 放到后台线程池，
// 返回 Promise，JS 线程不等。悬停、截图、识字、读剪贴板应走异步版本，界面才不会卡。

// native_module 必须在 crate 根上。
#[cfg(feature = "nsh")]
#[nsh_core::prelude::native_module("mark-os")]
fn native(registry: &mut nsh_core::prelude::Registry) {
    registry.module::<nsh::MarkOS>();
}

#[cfg(feature = "nsh")]
mod nsh {
    use nsh_core::prelude::{blocking, module, run_on_main_thread};

    use super::*;
    use crate::types::{CaptureOptions, Draft, Item, Project};

    /// 在后台线程池里跑 work，结果交回 JS 的 Promise。
    async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
        blocking(work).await.map_err(|e| Error::new(format!("后台任务中断：{e}")))?
    }

    /// Mark 的系统层：读屏、截图、识字、权限、项目文件夹。形状见 os.ts 的 MarkOS。
    #[module]
    pub struct MarkOS;

    #[module]
    impl MarkOS {
        /// 四项授权的现状。只查，不弹框。
        pub fn permissions() -> Permissions {
            super::permissions()
        }

        /// 跳到系统设置的对应面板。
        pub fn open_permission_settings(kind: PermissionKind) -> Result<()> {
            super::open_permission_settings(kind)
        }

        /// 指针的全局位置（pt，主屏左上为原点）。几乎零开销。
        pub fn pointer() -> Point {
            super::pointer()
        }

        /// 点下位置的最深元素链。chain[0] 最深，逐级往上直到窗口。同步：会占用 JS 线程几毫秒。
        pub fn hit_test(p: Point) -> Result<Target> {
            super::hit_test(p)
        }

        /// hitTest 的后台版本。悬停时保持至多一个在途，结果回来再用最新指针发下一个。
        pub async fn hit_test_async(p: Point) -> Result<Target> {
            off_thread(move || super::hit_test(p)).await
        }

        /// 前台应用当前选中的文字；没有为 null。
        pub fn selected_text() -> Option<TextRead> {
            super::selected_text()
        }

        /// selectedText 的后台版本。
        pub async fn selected_text_async() -> Result<Option<TextRead>> {
            off_thread(|| Ok(super::selected_text())).await
        }

        /// 截 rect 到 dest（绝对路径，.png）。默认不含 Mark 自己的窗口；opts.includeSelf 为 true 时保留。
        pub fn capture(rect: Rect, dest: String, opts: Option<CaptureOptions>) -> Result<Shot> {
            super::capture(rect, &dest, include_self(opts))
        }

        /// capture 的后台版本。
        pub async fn capture_async(rect: Rect, dest: String, opts: Option<CaptureOptions>) -> Result<Shot> {
            off_thread(move || super::capture(rect, &dest, include_self(opts))).await
        }

        /// 识别 rect 里的文字：先试重合的原生选区，再用系统 OCR。
        pub fn read_text(rect: Rect) -> Result<TextRead> {
            super::read_text(rect)
        }

        /// readText 的后台版本。OCR 可能要几百毫秒（首次准备模型更久），界面应走这里。
        pub async fn read_text_async(rect: Rect) -> Result<TextRead> {
            off_thread(move || super::read_text(rect)).await
        }

        /// rect 里屏上文字的排布（后台线程）：逐行文字、位置与逐字分界 cuts。「框文字」预读整扇窗口用。
        pub async fn text_layout_async(rect: Rect) -> Result<TextRead> {
            off_thread(move || super::text_layout(rect)).await
        }

        /// 剪贴板里有图片就存成 PNG 到 dest，返回像素尺寸；没有图片为 null。
        pub fn clipboard_image(dest: String) -> Result<Option<Shot>> {
            super::clipboard_image(&dest)
        }

        /// clipboardImage 的后台版本。
        pub async fn clipboard_image_async(dest: String) -> Result<Option<Shot>> {
            off_thread(move || super::clipboard_image(&dest)).await
        }

        /// 项目根目录。默认 ~/Mark（Windows %USERPROFILE%\Mark）。
        pub fn root() -> String {
            crate::fs::Folders::system().root().to_string_lossy().into_owned()
        }

        /// 旧版默认根目录 ~/Documents/Mark 搬到 ~/Mark（没设过根目录、新位置还没有时，只做一次）。搬了返回从哪到哪。
        pub fn migrate_root() -> Result<Option<crate::types::RootMove>> {
            crate::fs::Folders::system().migrate()
        }

        /// 改项目根目录（绝对路径），写进平台设置目录。
        pub fn set_root(path: String) -> Result<()> {
            crate::fs::Folders::system().set_root(&path)
        }

        /// 盖满整屏的层还开着（每 250ms 报一次，关上时报 false）。返回期间是否被看门狗救过。
        pub fn overlay_beat(up: bool) -> bool {
            super::overlay_beat(up)
        }

        /// 验收用：堵住主线程（只在 MARK_WATCHDOG_TEST=1 时生效）。
        pub fn block_main_for_test(ms: u32) -> bool {
            super::block_main_for_test(ms)
        }

        /// 换根目录时把原来根目录下的组搬到新根目录：同名的与搬不了的留在原处并写明原因。
        pub fn move_projects(from: String, to: String) -> Result<crate::types::Moved> {
            crate::fs::move_projects(&from, &to)
        }

        /// path 落在会被云盘同步的地方时说是哪儿，否则 null。
        pub fn cloud_place(path: String) -> Option<String> {
            super::cloud_place(&path)
        }

        /// 系统的选文件夹窗口（在主线程上开，可新建文件夹）。选了给绝对路径，取消为 null。
        pub async fn choose_folder_async(start: Option<String>) -> Result<Option<String>> {
            run_on_main_thread(move || super::choose_folder(start.as_deref())).await.map_err(|e| Error::new(e.to_string()))
        }

        /// 全部项目，按 updatedAt 新到旧。
        pub fn projects() -> Result<Vec<Project>> {
            crate::fs::Folders::system().projects()
        }

        /// 在根目录下新建项目。
        pub fn create_project(name: String) -> Result<Project> {
            crate::fs::Folders::system().create_project(&name)
        }

        /// 改项目名。
        pub fn rename_project(path: String, name: String) -> Result<Project> {
            crate::fs::rename_project(&path, &name)
        }

        /// 项目里的批注，按编号。
        pub fn items(project_path: String) -> Result<Vec<Item>> {
            crate::fs::items(&project_path)
        }

        /// 新增（无 n）或改写（有 n）一条批注，重写 mark.md。
        pub fn save_item(project_path: String, item: Draft) -> Result<Item> {
            crate::fs::save_item(&project_path, item)
        }

        /// 删除一条批注和它的图，重写 mark.md。编号不复用。
        pub fn delete_item(project_path: String, n: u32) -> Result<()> {
            crate::fs::delete_item(&project_path, n)
        }

        /// 删掉 shots/ 里一张已经没有批注引用的图。
        pub fn delete_shot(project_path: String, shot: String) -> Result<()> {
            crate::fs::delete_shot(&project_path, &shot)
        }

        /// 在访达 / 资源管理器里显示这个路径。
        pub fn reveal(path: String) -> Result<()> {
            super::reveal(&path)
        }

        /// 选中那一刻冻结点所在的整块屏（后台线程），返回编号。opts.includeSelf 时保留 Mark 的把手与面板。
        pub async fn freeze_async(at: Point, opts: Option<CaptureOptions>) -> Result<u32> {
            off_thread(move || super::freeze(at, include_self(opts))).await
        }

        /// 确认时从冻结的整屏写图（后台线程），之后释放它：底图、必要时的全貌图与局部图。
        pub async fn keep_frozen_async(id: u32, spec: Keep) -> Result<Kept> {
            off_thread(move || super::keep_frozen(id, spec)).await
        }

        /// 画一扇窗口的概览图（后台线程）。
        pub async fn render_overview_async(spec: Overview) -> Result<Shot> {
            off_thread(move || super::render_overview(spec)).await
        }

        /// 拍改后图（后台线程）：找回那扇窗口，切出改前那一块写到 dest；没找到窗口为 null。
        pub async fn reshoot_async(spec: Reshoot) -> Result<Option<Shot>> {
            off_thread(move || super::reshoot(spec)).await
        }

        /// 下好的更新与正在跑的 Mark 是不是同一个签名（后台线程：要解包与 codesign）。null 可以装，否则是不能装的原因。
        pub async fn update_signer_async(app_id: String) -> Result<Option<String>> {
            off_thread(move || Ok(super::update_signer(&app_id))).await
        }

        /// 截图的暂存目录（NSH 的缓存目录下 snip/，fs.read 放行它，界面才画得出截下的屏与钉图）。
        /// 进程里第一次调用时清掉上次运行留下的整屏与钉图。
        pub fn snip_dir() -> Result<String> {
            let dir = nsh_core::cache_dir().ok_or_else(|| Error::new("没有缓存目录，截不了图"))?.join("snip");
            crate::snip::prepare(&dir, false)?;
            Ok(dir.to_string_lossy().into_owned())
        }

        /// 截图（后台线程）：截下点 at 所在的整块屏，原图与打码底图写进 dir。
        pub async fn snap_screen_async(at: Point, dir: String) -> Result<Snap> {
            off_thread(move || super::snap_screen(at, &dir)).await
        }

        /// 界面画好的 PNG 字节写到 dest（后台线程，原子写）。
        pub async fn write_png_async(bytes: Vec<u8>, dest: String) -> Result<Shot> {
            off_thread(move || super::write_png(&bytes, &dest)).await
        }

        /// 把一张 PNG 放上剪贴板（后台线程）。
        pub async fn copy_png_async(path: String) -> Result<()> {
            off_thread(move || super::copy_png(&path)).await
        }

        /// 系统的另存为窗口（在主线程上开）。取消为 null。
        pub async fn save_as_async(name: String) -> Result<Option<String>> {
            run_on_main_thread(move || super::save_as(&name)).await.map_err(|e| Error::new(e.to_string()))?
        }

        /// 放弃：释放冻结的整屏。
        pub fn drop_frozen(id: u32) {
            super::drop_frozen(id)
        }

        /// 完整落在 rect 里的界面元素（后台线程，至多 20 个）。
        pub async fn elements_in_async(rect: Rect) -> Result<Vec<Element>> {
            off_thread(move || Ok(super::elements_in(rect))).await
        }

        /// 盖在 frame 上的拾取层面板拿键盘，不激活 Mark（在主线程上做）。返回它是不是键盘窗口。
        pub async fn take_keyboard_async(frame: Rect) -> Result<bool> {
            run_on_main_thread(move || super::take_keyboard(frame)).await.map_err(|e| Error::new(e.to_string()))
        }

        /// 按住说话键的现状（便宜，界面每几十毫秒问一次）。key 缺省为 ⌃（Windows Ctrl）。
        pub fn push_key(key: Option<TalkKey>) -> PushKey {
            super::push_key(key.unwrap_or_default())
        }

        /// 开始听（后台线程：可能要等用户在系统弹框里点授权）。返回用的语言。
        pub async fn listen_async(langs: Vec<String>) -> Result<String> {
            off_thread(move || super::listen(&langs)).await
        }

        /// 现在听到的字与响度。
        pub fn heard() -> Heard {
            super::heard()
        }

        /// 停下并等最终结果（后台线程，至多约 1.5 秒）。
        pub async fn stop_listening_async() -> Result<Heard> {
            off_thread(|| Ok(super::stop_listening())).await
        }

        /// 开发版的 Mark 源码目录；找不到源码（发行版）为 null。
        pub fn source_dir() -> Option<String> {
            super::source_dir()
        }

        /// Mark 自己的进程号：批注 Mark 本身时记进 app.pid（NSH 不给自己的进程号）。
        pub fn own_pid() -> i64 {
            i64::from(std::process::id())
        }
    }

    fn include_self(opts: Option<CaptureOptions>) -> bool {
        opts.and_then(|o| o.include_self).unwrap_or(false)
    }
}
