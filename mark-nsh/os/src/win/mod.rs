// [INPUT]: 依赖 uia（界面树与选区）、shot（截图、OCR、剪贴板图片）与 Win32 的显示器、光标、DPI 查询。
// [OUTPUT]: 提供 Windows 版 permissions、open_permission_settings、pointer、hit_test、selected_text、capture、read_text、
//           clipboard_image、Still / freeze / keep、window（拍改后图，未做，明确报错）、elements_in（框内控件）、reveal、choose_folder（IFileOpenDialog 选文件夹）、copy_png / save_as（截图的复制与另存为）、cloud_place（OneDrive）、overlay_beat（看门狗，未做）、take_keyboard（交给 NSH）、push_key（Ctrl 单独按着）与 listen / heard / stop_listening（听写未做，明确报错），以及物理像素与逻辑点的换算（to_logical、to_physical、rect_to_logical）。
// [POS]: mark-os 的 Windows 实现（10 2004+）。函数签名与 mac 模块一致，由 lib.rs 按 cfg 选用。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 坐标：os.ts 要求全局逻辑点、主屏左上为原点。Windows 给的是物理像素（进程按每显示器 DPI 感知运行）。
// 混合 DPI：先按 NSH 的相邻屏布局排出各屏的逻辑原点，缩放只作用于屏内偏移。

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
    origin: Point,
}

impl Monitor {
    fn logical(&self) -> Rect {
        let s = self.scale;
        Rect {
            x: self.origin.x,
            y: self.origin.y,
            w: (self.phys.right - self.phys.left) as f64 / s,
            h: (self.phys.bottom - self.phys.top) as f64 / s,
        }
    }

    fn point(&self, x: i32, y: i32) -> Point {
        Point {
            x: self.origin.x + f64::from(x - self.phys.left) / self.scale,
            y: self.origin.y + f64::from(y - self.phys.top) / self.scale,
        }
    }

    fn pixel(&self, p: Point) -> (i32, i32, f64) {
        (
            self.phys.left + ((p.x - self.origin.x) * self.scale).round() as i32,
            self.phys.top + ((p.y - self.origin.y) * self.scale).round() as i32,
            self.scale,
        )
    }
}

// 在逻辑桌面上拼接相邻显示器。沿相接的边按已放置屏的比例确定偏移，
// 垂直于边的方向对齐两屏边缘。屏幕同时接触多块屏时选择需要移动最少的位置。
fn layout(list: &mut [Monitor]) {
    list.sort_by_key(|m| (!m.primary, m.phys.left, m.phys.top));
    let Some(base) = list.first().map(|m| m.scale) else { return };
    for m in list.iter_mut() {
        m.origin = Point { x: m.phys.left as f64 / base, y: m.phys.top as f64 / base };
    }
    let mut placed = vec![0usize];
    for _ in 1..list.len() {
        let count = placed.len();
        for i in 1..list.len() {
            if placed.contains(&i) {
                continue;
            }
            let c = list[i].phys;
            let mut choice: Option<(f64, Point)> = None;
            for &j in &placed {
                let parent = list[j];
                let p = parent.phys;
                let horizontal = p.top <= c.bottom && c.top <= p.bottom && (p.right == c.left || p.left == c.right);
                let vertical = p.left <= c.right && c.left <= p.right && (p.bottom == c.top || p.top == c.bottom);
                if !horizontal && !vertical {
                    continue;
                }
                let mut r = list[i].logical();
                let at = parent.point(c.left, c.top);
                r.x = if horizontal && c.right == p.left { parent.origin.x - r.w } else { at.x };
                r.y = if !horizontal && c.bottom == p.top { parent.origin.y - r.h } else { at.y };
                let start = (r.x, r.y);
                for _ in 0..placed.len() {
                    let Some(other) = placed
                        .iter()
                        .map(|&k| list[k].logical())
                        .find(|b| r.intersect(b).is_some_and(|overlap| overlap.w > 0.001 && overlap.h > 0.001))
                    else {
                        break;
                    };
                    if horizontal {
                        r.x = if c.left == p.right { other.x + other.w } else { other.x - r.w };
                    } else {
                        r.y = if c.top == p.bottom { other.y + other.h } else { other.y - r.h };
                    }
                }
                let shift = (r.x - start.0).abs() + (r.y - start.1).abs();
                if choice.is_none_or(|(best, _)| shift < best) {
                    choice = Some((shift, Point { x: r.x, y: r.y }));
                }
            }
            if let Some((_, at)) = choice {
                list[i].origin = at;
                placed.push(i);
            }
        }
        if count == placed.len() {
            break;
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
                origin: Point::default(),
            });
        }
        true.into()
    }
    let mut list: Vec<Monitor> = Vec::new();
    let _ = unsafe { EnumDisplayMonitors(None, None, Some(collect), LPARAM(&mut list as *mut _ as isize)) };
    layout(&mut list);
    list
}

fn contains(r: &RECT, x: i32, y: i32) -> bool {
    x >= r.left && x < r.right && y >= r.top && y < r.bottom
}

/// 物理像素 → 逻辑点。
pub(super) fn to_logical(x: i32, y: i32) -> Point {
    let all = monitors();
    all.iter()
        .find(|m| contains(&m.phys, x, y))
        .or_else(|| all.first())
        .map(|m| m.point(x, y))
        .unwrap_or(Point { x: x as f64, y: y as f64 })
}

/// 逻辑点 → 物理像素：先找逻辑范围包含该点的显示器，再乘它的缩放。
pub(super) fn to_physical(p: Point) -> (i32, i32, f64) {
    let all = monitors();
    all.iter().find(|m| m.logical().contains(p)).or_else(|| all.first()).map(|m| m.pixel(p)).unwrap_or((
        p.x.round() as i32,
        p.y.round() as i32,
        1.0,
    ))
}

// 右下角是开区间端点，整屏截图右下角可能落在另一块屏或桌面之外，不能另选缩放。
fn pixel_bounds(all: &[Monitor], r: Rect) -> (i32, i32, i32, i32) {
    let top = Point { x: r.x, y: r.y };
    let end = Point { x: r.x + r.w, y: r.y + r.h };
    let here = all.iter().find(|m| m.logical().contains(top)).or_else(|| all.first());
    let Some(m) = here else { return (r.x as i32, r.y as i32, end.x as i32, end.y as i32) };
    let (x, y, _) = m.pixel(top);
    let b = m.logical();
    let last = if end.x <= b.x + b.w + 0.001 && end.y <= b.y + b.h + 0.001 {
        m
    } else {
        all.iter().find(|s| s.logical().contains(Point { x: end.x - 0.001, y: end.y - 0.001 })).unwrap_or(m)
    };
    let (right, bottom, _) = last.pixel(end);
    (x, y, right, bottom)
}

pub(super) fn rect_to_logical(r: RECT) -> Rect {
    let all = monitors();
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    let screen = all.iter().find(|m| contains(&m.phys, r.left + w / 2, r.top + h / 2)).or_else(|| all.first());
    let at = screen.map(|m| m.point(r.left, r.top)).unwrap_or(Point { x: r.left as f64, y: r.top as f64 });
    let scale = screen.map_or(1.0, |m| m.scale);
    Rect { x: at.x, y: at.y, w: w as f64 / scale, h: h as f64 / scale }
}

pub(super) fn display_at(p: Point) -> Display {
    let all = monitors();
    let found = all.iter().find(|m| m.logical().contains(p)).or_else(|| all.iter().find(|m| m.primary)).copied();
    match found {
        Some(m) => Display { id: format!("{:?}", m.handle.0), frame: m.logical(), scale: m.scale },
        None => Display { id: "0".into(), frame: Rect::default(), scale: 1.0 },
    }
}

#[cfg(test)]
mod coordinates {
    use super::*;
    fn screen(left: i32, top: i32, width: i32, height: i32, scale: f64) -> Monitor {
        Monitor {
            handle: HMONITOR::default(),
            phys: RECT { left, top, right: left + width, bottom: top + height },
            primary: left == 0 && top == 0,
            scale,
            origin: Point::default(),
        }
    }

    #[test]
    fn mixed_dpi_round_trip_and_full_screen_crop() {
        let mut screens = [screen(2880, -300, 1920, 1080, 1.0), screen(0, 0, 2880, 1800, 1.5), screen(-1600, 150, 1600, 900, 1.25)];
        layout(&mut screens);
        assert_eq!(screens[1].origin, Point { x: -1280.0, y: 100.0 });
        assert_eq!(screens[2].origin, Point { x: 1920.0, y: -200.0 });
        for m in screens {
            let r = m.phys;
            assert_eq!(pixel_bounds(&screens, m.logical()), (r.left, r.top, r.right, r.bottom));
            for (x, y) in [(r.left, r.top), (r.right - 1, r.bottom - 1)] {
                let at = m.point(x, y);
                let hit = screens.iter().find(|s| s.logical().contains(at)).unwrap();
                assert_eq!(hit.pixel(at), (x, y, m.scale));
            }
        }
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

/// 只列出完整落入框内的控件。
pub fn elements_in(rect: Rect) -> Vec<crate::types::Element> {
    uia::elements_in(rect)
}

pub use shot::copy_png;

/// 由主线程调用，尽量让系统对话框跟着截图层。取消时保留正在编辑的选区。
pub fn save_as(name: &str) -> Result<Option<String>> {
    use windows::Win32::Foundation::ERROR_CANCELLED;
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize};
    use windows::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow;
    use windows::Win32::UI::Shell::{
        Common::COMDLG_FILTERSPEC, FOS_FORCEFILESYSTEM, FOS_OVERWRITEPROMPT, FOS_PATHMUSTEXIST, FOS_STRICTFILETYPES,
        FileSaveDialog, IFileSaveDialog, SIGDN_FILESYSPATH,
    };
    use windows::core::{HSTRING, w};

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }
    let fail = |e: windows::core::Error| Error::new(format!("截图另存为失败：{e}"));
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().map_err(fail)?;
        let _apartment = Apartment;
        let dialog: IFileSaveDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER).map_err(fail)?;
        let options = dialog.GetOptions().map_err(fail)?;
        dialog.SetOptions(options | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT | FOS_PATHMUSTEXIST | FOS_STRICTFILETYPES).map_err(fail)?;
        dialog.SetFileTypes(&[COMDLG_FILTERSPEC { pszName: w!("PNG 图片"), pszSpec: w!("*.png") }]).map_err(fail)?;
        dialog.SetDefaultExtension(w!("png")).map_err(fail)?;
        dialog.SetFileName(&HSTRING::from(name)).map_err(fail)?;
        let owner = GetActiveWindow();
        if let Err(e) = dialog.Show((!owner.is_invalid()).then_some(owner)) {
            return if e.code() == ERROR_CANCELLED.to_hresult() { Ok(None) } else { Err(fail(e)) };
        }
        let raw = dialog.GetResult().map_err(fail)?.GetDisplayName(SIGDN_FILESYSPATH).map_err(fail)?;
        let path = raw.to_string();
        CoTaskMemFree(Some(raw.0.cast()));
        path.map(Some).map_err(|_| Error::new("无法读取另存为路径"))
    }
}

/// 系统的选文件夹窗口（IFileOpenDialog + FOS_PICKFOLDERS，自带新建文件夹），从 start 开始。取消或出错为 None。
pub fn choose_folder(start: Option<&str>) -> Option<String> {
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree};
    use windows::Win32::UI::Shell::{
        FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, SIGDN_FILESYSPATH,
    };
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
