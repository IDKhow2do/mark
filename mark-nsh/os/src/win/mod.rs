// [INPUT]: 依赖 uia（界面树与选区）、shot（截图、OCR、剪贴板图片）与 Win32 的显示器、光标、DPI 查询。
// [OUTPUT]: 提供 Windows 版 permissions、open_permission_settings、pointer、hit_test、selected_text、capture、read_text、
//           clipboard_image、Still / freeze / keep、window（拍改后图，未做，明确报错）、elements_in（暂为空）、reveal、choose_folder（IFileOpenDialog 选文件夹）、copy_png / save_as（截图的复制与另存为，未做，明确报错）、cloud_place（OneDrive）、overlay_beat（看门狗，未做）、take_keyboard（交给 NSH）、push_key（Ctrl 单独按着）与 listen / heard / stop_listening（听写未做，明确报错），以及物理像素与逻辑点的换算（to_logical、to_physical、rect_to_logical）。
// [POS]: mark-os 的 Windows 实现（10 2004+）。函数签名与 mac 模块一致，由 lib.rs 按 cfg 选用。
//        本机是 Mac：这里只经过 cargo check，运行时未验证。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 坐标：os.ts 要求全局逻辑点、主屏左上为原点。Windows 给的是物理像素（进程按每显示器 DPI 感知运行）。
// 换算按点所在显示器的缩放：逻辑 = 物理 / 缩放。各屏缩放相同时精确；混合 DPI 时各屏内部一致，跨屏边界可能有缝。

mod shot;
mod uia;

use std::path::Path;

use windows::Win32::Foundation::{LPARAM, POINT, RECT};
use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, MONITORINFOF_PRIMARY};
use windows::core::BOOL;

use crate::types::{Display, PermissionKind, Permissions, Point, Rect, Shot, Target, TextRead};
use crate::{Error, Result};

// ============================================================================
//  显示器与坐标
// ============================================================================

#[derive(Clone, Copy)]
pub(super) struct Monitor {
    pub handle: HMONITOR,
    pub phys: RECT,
    pub scale: f64,
    pub primary: bool,
}

impl Monitor {
    fn logical(&self) -> Rect {
        let s = self.scale;
        Rect {
            x: self.phys.left as f64 / s,
            y: self.phys.top as f64 / s,
            w: (self.phys.right - self.phys.left) as f64 / s,
            h: (self.phys.bottom - self.phys.top) as f64 / s,
        }
    }
}

pub(super) fn monitors() -> Vec<Monitor> {
    unsafe extern "system" fn collect(handle: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
        let list = unsafe { &mut *(data.0 as *mut Vec<Monitor>) };
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        if unsafe { GetMonitorInfoW(handle, &mut info) }.as_bool() {
            let (mut dx, mut dy) = (96u32, 96u32);
            let _ = unsafe { GetDpiForMonitor(handle, MDT_EFFECTIVE_DPI, &mut dx, &mut dy) };
            list.push(Monitor {
                handle,
                phys: info.rcMonitor,
                scale: (dx as f64 / 96.0).max(1.0),
                primary: info.dwFlags & MONITORINFOF_PRIMARY != 0,
            });
        }
        true.into()
    }
    let mut list: Vec<Monitor> = Vec::new();
    let _ = unsafe { EnumDisplayMonitors(None, None, Some(collect), LPARAM(&mut list as *mut _ as isize)) };
    list
}

fn contains(r: &RECT, x: i32, y: i32) -> bool {
    x >= r.left && x < r.right && y >= r.top && y < r.bottom
}

/// 物理像素 → 逻辑点。
pub(super) fn to_logical(x: i32, y: i32) -> Point {
    let all = monitors();
    let scale = all.iter().find(|m| contains(&m.phys, x, y)).or_else(|| all.iter().find(|m| m.primary)).map(|m| m.scale).unwrap_or(1.0);
    Point { x: x as f64 / scale, y: y as f64 / scale }
}

/// 逻辑点 → 物理像素：先找逻辑范围包含该点的显示器，再乘它的缩放。
pub(super) fn to_physical(p: Point) -> (i32, i32, f64) {
    let all = monitors();
    let scale = all.iter().find(|m| m.logical().contains(p)).or_else(|| all.iter().find(|m| m.primary)).map(|m| m.scale).unwrap_or(1.0);
    ((p.x * scale).round() as i32, (p.y * scale).round() as i32, scale)
}

pub(super) fn rect_to_logical(r: RECT) -> Rect {
    let scale = to_physical_scale_of(r.left + (r.right - r.left) / 2, r.top + (r.bottom - r.top) / 2);
    Rect { x: r.left as f64 / scale, y: r.top as f64 / scale, w: (r.right - r.left) as f64 / scale, h: (r.bottom - r.top) as f64 / scale }
}

fn to_physical_scale_of(x: i32, y: i32) -> f64 {
    let all = monitors();
    all.iter().find(|m| contains(&m.phys, x, y)).or_else(|| all.iter().find(|m| m.primary)).map(|m| m.scale).unwrap_or(1.0)
}

pub(super) fn display_at(p: Point) -> Display {
    let all = monitors();
    let found = all.iter().find(|m| m.logical().contains(p)).or_else(|| all.iter().find(|m| m.primary)).copied();
    match found {
        Some(m) => Display { id: format!("{:?}", m.handle.0), frame: m.logical(), scale: m.scale },
        None => Display { id: "0".into(), frame: Rect::default(), scale: 1.0 },
    }
}

// ============================================================================
//  平台函数
// ============================================================================

/// Windows 读界面树和截图都不需要用户授权。
pub fn permissions() -> Permissions {
    Permissions { accessibility: true, screen: true, microphone: true, speech: true }
}

/// 没有对应的系统开关，什么也不做。
pub fn open_permission_settings(_: PermissionKind) -> Result<()> {
    Ok(())
}

pub fn pointer() -> Point {
    let mut p = POINT::default();
    if unsafe { GetCursorPos(&mut p) }.is_err() {
        return Point::default();
    }
    to_logical(p.x, p.y)
}

pub fn hit_test(p: Point) -> Result<Target> {
    uia::hit_test(p)
}

pub fn selected_text() -> Option<TextRead> {
    uia::selected_text()
}

pub fn capture(rect: Rect, dest: &Path, include_self: bool) -> Result<Shot> {
    shot::capture(rect, dest, include_self)
}

/// 先读与框重合的原生选区（UIA TextPattern），没有再截图交给 Windows.Media.Ocr。
pub fn read_text(rect: Rect) -> Result<TextRead> {
    if let Some(selected) = uia::selection_in(rect) {
        return Ok(selected);
    }
    shot::ocr(rect)
}

/// 屏上文字的排布：只截图识字（不看选区），行不带逐字分界。
pub fn text_layout(rect: Rect) -> Result<TextRead> {
    shot::ocr(rect)
}

pub fn clipboard_image(dest: &Path) -> Result<Option<Shot>> {
    shot::clipboard_image(dest)
}

pub use shot::Still;

pub fn freeze(at: Point, include_self: bool) -> Result<Still> {
    shot::freeze(at, include_self)
}

pub use shot::{covered, pixels, read_png, region, write_png};

/// 拍改后图：Windows 还没做按窗口找回与单独截图，明确报错。
pub fn window(_bundle: &str, _title: &str) -> Result<Option<Still>> {
    Err(Error::new("Windows 上还不能拍改后图"))
}

/// 框里的元素：Windows 暂不读（UI Automation 遍历另做），返回空。
pub fn elements_in(_rect: Rect) -> Vec<crate::types::Element> {
    Vec::new()
}

/// 截图放上剪贴板：还没做（截图在 Windows 上只经过编译），明确报错，界面写一句并给「另存为」。
pub fn copy_png(_: &Path) -> Result<()> {
    Err(Error::new("Windows 上还不能复制截图，请用另存为"))
}

/// 另存为窗口：还没做（IFileSaveDialog），明确报错。
pub fn save_as(_: &str) -> Result<Option<String>> {
    Err(Error::new("Windows 上还没有另存为窗口"))
}

/// 系统的选文件夹窗口（IFileOpenDialog + FOS_PICKFOLDERS，自带新建文件夹），从 start 开始。取消或出错为 None。
pub fn choose_folder(start: Option<&str>) -> Option<String> {
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree};
    use windows::Win32::UI::Shell::{FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, SIGDN_FILESYSPATH};
    use windows::core::HSTRING;
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let options = dialog.GetOptions().ok()?;
        dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM).ok()?;
        if let Some(start) = start
            && let Ok(folder) = SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(start), None)
        {
            let _ = dialog.SetFolder(&folder);
        }
        dialog.Show(None).ok()?;
        let name = dialog.GetResult().ok()?.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let path = name.to_string().ok();
        CoTaskMemFree(Some(name.0 as *const _));
        path
    }
}

/// 拾取层看门狗：Windows 还没做（NSH 在 Windows 上的拾取层另算），报了也什么都不做。
pub fn overlay_beat(_: bool) -> bool {
    false
}

pub fn block_main_for_test(_: u32) -> bool {
    false
}

/// path 在 OneDrive 里（同步中的「文档」「桌面」也被挪到那里）时说是哪儿，否则 None。
pub fn cloud_place(path: &Path) -> Option<String> {
    ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"]
        .iter()
        .filter_map(std::env::var_os)
        .filter(|root| !root.is_empty())
        .any(|root| path.starts_with(root))
        .then(|| "OneDrive".to_owned())
}

pub fn reveal(path: &Path) -> Result<()> {
    let mut arg = std::ffi::OsString::from("/select,");
    arg.push(path.as_os_str());
    std::process::Command::new("explorer.exe").arg(arg).spawn().map(|_| ()).map_err(|e| Error::new(format!("打不开资源管理器：{e}")))
}

/// Windows 上 NSH 的 focus() 已让拾取层拿到键盘，这里不另做。只经 cargo check。
pub fn take_keyboard(_frame: Rect) -> bool {
    false
}

// ============================================================================
//  按住说话：Windows 先只认键（Ctrl 单独按着），听写还没做
// ============================================================================

/// Ctrl 是不是单独按着（没和 ⇧、Alt、Win 一起）。Windows 读不到 fn，选了 fn 时恒为没按。只经 cargo check。
pub fn push_key(key: crate::types::TalkKey) -> crate::types::PushKey {
    if key != crate::types::TalkKey::Control {
        return crate::types::PushKey::default();
    }
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT};
    let down = |k: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY| unsafe { GetAsyncKeyState(i32::from(k.0)) } < 0;
    let held = down(VK_CONTROL);
    let others = down(VK_SHIFT) || down(VK_MENU) || down(VK_LWIN) || down(VK_RWIN);
    crate::types::PushKey { held, alone: held && !others }
}

/// 听写在 Windows 上还没做：明确报错，界面就地说一句。
pub fn listen(_langs: &[String]) -> Result<String> {
    Err(Error::new("这台电脑还不能按住说话（Windows 版听写还没做）"))
}

pub fn heard() -> crate::types::Heard {
    crate::types::Heard::default()
}

pub fn stop_listening() -> crate::types::Heard {
    crate::types::Heard::default()
}
