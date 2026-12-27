// [INPUT]: 依赖 ax（界面树读取与选区）、hit（悬停命中与框内元素）、capture（截图）、still（选中即冻结）、ocr（识字）、clipboard（剪贴板图片）、screen（窗口与显示器）、speech（按住说话）、update（判断 ad hoc 签名 .app），
//          以及 AppKit 的 NSWorkspace、NSApplication、NSPanel 与系统自带的 /usr/bin/tccutil。
// [OUTPUT]: 提供 macOS 版 permissions、open_permission_settings、pointer、hit_test、selected_text、capture、read_text、
//           clipboard_image、Still / freeze / keep（冻结现场与落盘）、window（拍改后图：找回一扇窗口单独截）、push_key / listen / heard / stop_listening（按住说话，见 speech）、elements_in、reveal、
//           choose_folder（NSOpenPanel 选文件夹）、save_as（NSSavePanel 另存为）、copy_png（截图放上剪贴板）、cloud_place（iCloud 与云盘的位置）、take_keyboard（拾取层面板拿键盘，不激活 Mark）、
//           overlay_beat / block_main_for_test（拾取层的看门狗，见 watchdog）。
// [POS]: mark-os 的 macOS 实现（14+）。函数签名与 win 模块一致，由 lib.rs 按 cfg 选用。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

mod ax;
mod capture;
mod clipboard;
mod hit;
mod ocr;
mod screen;
mod speech;
mod still;
#[cfg(test)]
mod tests;
mod watchdog;

pub use speech::{heard, push_key, stop_listening};
pub use still::Still;
pub use watchdog::{beat as overlay_beat, block_main_for_test};

use std::path::Path;

use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSModalResponseOK, NSOpenPanel, NSPanel, NSPopUpMenuWindowLevel, NSSavePanel, NSWindowStyleMask, NSWorkspace};
use objc2_application_services::{AXIsProcessTrustedWithOptions, kAXTrustedCheckOptionPrompt};
use objc2_core_foundation::{CFBoolean, CFDictionary, CFString, CFType};
use objc2_core_graphics::{CGEvent, CGImage, CGRequestScreenCaptureAccess};
use objc2_foundation::{NSArray, NSBundle, NSNumber, NSString, NSURL, NSURLIsUbiquitousItemKey};

use crate::types::{Element, PermissionKind, Permissions, Point, Rect, Shot, Size, Target, TextRead};
use crate::{Error, Result};

/// 只查不弹。第一次调用时顺手在后台预热窗口列表与显示器信息（进程里第一次读要几十毫秒），
/// 让第一次悬停也不卡。界面启动时通常先查权限。
pub fn permissions() -> Permissions {
    static WARM: std::sync::Once = std::sync::Once::new();
    WARM.call_once(|| {
        std::thread::spawn(|| {
            let p = pointer();
            let _ = screen::display_at(p);
            let _ = screen::windows_at(p);
        });
    });
    Permissions {
        accessibility: ax::trusted(),
        screen: capture::screen_allowed(),
        microphone: speech::microphone_status() == 3,
        speech: speech::speech_status() == 3,
    }
}

pub(super) fn tcc_service(kind: PermissionKind) -> &'static str {
    match kind {
        PermissionKind::Accessibility => "Accessibility",
        PermissionKind::Screen => "ScreenCapture",
        PermissionKind::Microphone => "Microphone",
        PermissionKind::Speech => "SpeechRecognition",
    }
}

/// ad hoc 签名的 .app 返回它的 Bundle ID；稳定签名、未签名或无包标识返回 None。
pub(super) fn ad_hoc_bundle_id(app: &Path) -> Option<String> {
    let requirement = crate::update::designated_requirement(app)?;
    if crate::update::keeps_signer(&requirement) {
        return None;
    }
    let bundle = NSBundle::bundleWithPath(&NSString::from_str(&app.to_string_lossy()))?;
    bundle.bundleIdentifier().map(|id| id.to_string()).filter(|id| !id.trim().is_empty())
}

/// ad hoc 签名的包更新后，旧版本的 cdhash 仍留在系统 TCC 里（系统设置里开关仍显示打开，开关拨动也不更新 cdhash），
/// 导致 tccd 一直以「Failed to match existing code requirement」拒绝。当前未获授权时先清掉过期的 TCC 条目，
/// 之后的系统登记才会写入新构建的 cdhash。已获授权、稳定签名或开发运行都不动。
fn reset_stale_tcc(kind: PermissionKind) {
    let granted = match kind {
        PermissionKind::Accessibility => ax::trusted(),
        PermissionKind::Screen => capture::screen_allowed(),
        PermissionKind::Microphone => speech::microphone_status() == 3,
        PermissionKind::Speech => speech::speech_status() == 3,
    };
    if granted {
        return;
    }
    let Some(app) = crate::update::own_app() else { return };
    let Some(bundle_id) = ad_hoc_bundle_id(&app) else { return };
    let _ = std::process::Command::new("/usr/bin/tccutil").args(["reset", tcc_service(kind), &bundle_id]).output();
}

/// 先向系统登记一次授权请求（让 Mark 出现在列表里；ad hoc 签名且当前未获授权时先清过期 TCC 条目），再打开对应面板。
/// 麦克风与语音识别还没定时只弹系统的授权框（用户点了「去开启」才弹），定过了再打开面板。
pub fn open_permission_settings(kind: PermissionKind) -> Result<()> {
    reset_stale_tcc(kind);
    let pane = match kind {
        PermissionKind::Accessibility => {
            let key: &CFString = unsafe { kAXTrustedCheckOptionPrompt };
            let yes: &CFType = CFBoolean::new(true);
            let options = CFDictionary::<CFString, CFType>::from_slices(&[key], &[yes]);
            unsafe { AXIsProcessTrustedWithOptions(Some(options.as_ref())) };
            "Privacy_Accessibility"
        }
        PermissionKind::Screen => {
            CGRequestScreenCaptureAccess();
            "Privacy_ScreenCapture"
        }
        PermissionKind::Microphone => {
            if speech::ask_microphone() {
                return Ok(());
            }
            "Privacy_Microphone"
        }
        PermissionKind::Speech => {
            if speech::ask_speech() {
                return Ok(());
            }
            "Privacy_SpeechRecognition"
        }
    };
    let link = format!("x-apple.systempreferences:com.apple.preference.security?{pane}");
    let url = NSURL::URLWithString(&NSString::from_str(&link)).ok_or_else(|| Error::new("系统设置链接无效"))?;
    if NSWorkspace::sharedWorkspace().openURL(&url) { Ok(()) } else { Err(Error::new("打不开系统设置")) }
}

pub fn pointer() -> Point {
    let event = CGEvent::new(None);
    let p = CGEvent::location(event.as_deref());
    Point { x: p.x, y: p.y }
}

pub fn hit_test(p: Point) -> Result<Target> {
    Ok(hit::hit_test(p))
}

pub fn selected_text() -> Option<TextRead> {
    ax::selected_text(pointer())
}

pub fn capture(rect: Rect, dest: &Path, include_self: bool) -> Result<Shot> {
    let (image, _) = capture::grab(rect, include_self)?;
    capture::write_png(&image, dest)?;
    let pixels = Size { w: CGImage::width(Some(&image)) as f64, h: CGImage::height(Some(&image)) as f64 };
    Ok(Shot { path: dest.to_string_lossy().into_owned(), pixels })
}

/// 先读与框重合的原生选区（保留原文和标点），没有再截图识别。
pub fn read_text(rect: Rect) -> Result<TextRead> {
    if let Some(selected) = ax::selection_in(rect) {
        return Ok(selected);
    }
    let (image, covered) = capture::grab(rect, false)?;
    ocr::recognize(&image, covered)
}

/// 截 rect（不含 Mark）并识字，每行带逐字分界。不看原生选区：要的是屏上字的排布。
pub fn text_layout(rect: Rect) -> Result<TextRead> {
    let (image, covered) = capture::grab(rect, false)?;
    ocr::layout(&image, covered)
}

/// 把 path 那张 PNG 放上剪贴板（截图与钉图的「复制」）。
pub fn copy_png(path: &Path) -> Result<()> {
    clipboard::copy_png(path)
}

pub fn clipboard_image(dest: &Path) -> Result<Option<Shot>> {
    clipboard::clipboard_image(dest)
}

pub fn freeze(at: Point, include_self: bool) -> Result<Still> {
    still::freeze(at, include_self)
}

pub use still::{covered, pixels, read_png, region, window, write_png};

pub fn elements_in(rect: Rect) -> Vec<Element> {
    hit::elements_in(rect)
}

pub fn reveal(path: &Path) -> Result<()> {
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    NSWorkspace::sharedWorkspace().activateFileViewerSelectingURLs(&NSArray::from_retained_slice(&[url]));
    Ok(())
}

/// 系统的选文件夹窗口：只能选文件夹、可新建文件夹，从 start 开始。Mark 的面板浮在程序坞之上，
/// 这扇窗口要摆得更高才不被面板挡住；用户点了「更改…」才开，所以把 Mark 叫到前台。必须在主线程调用。
pub fn choose_folder(start: Option<&str>) -> Option<String> {
    let mtm = MainThreadMarker::new()?;
    let panel = NSOpenPanel::openPanel(mtm);
    panel.setCanChooseDirectories(true);
    panel.setCanChooseFiles(false);
    panel.setAllowsMultipleSelection(false);
    panel.setCanCreateDirectories(true);
    panel.setPrompt(Some(&NSString::from_str("用这个文件夹")));
    panel.setMessage(Some(&NSString::from_str("批注放在哪个文件夹")));
    if let Some(start) = start {
        panel.setDirectoryURL(Some(&NSURL::fileURLWithPath(&NSString::from_str(start))));
    }
    panel.setLevel(NSPopUpMenuWindowLevel);
    NSApplication::sharedApplication(mtm).activate();
    if panel.runModal() != NSModalResponseOK {
        return None;
    }
    Some(panel.URL()?.path()?.to_string())
}

/// 系统的另存为窗口：文件名先填 name，可新建文件夹。没写 .png 的补上。用户点了「另存为…」才开，所以把 Mark 叫到前台。
/// 必须在主线程调用。取消为 None。
pub fn save_as(name: &str) -> Result<Option<String>> {
    let Some(mtm) = MainThreadMarker::new() else { return Err(Error::new("另存为窗口要在主线程上开")) };
    let panel = NSSavePanel::savePanel(mtm);
    panel.setNameFieldStringValue(&NSString::from_str(name));
    panel.setCanCreateDirectories(true);
    panel.setLevel(NSPopUpMenuWindowLevel);
    NSApplication::sharedApplication(mtm).activate();
    if panel.runModal() != NSModalResponseOK {
        return Ok(None);
    }
    let Some(mut path) = panel.URL().and_then(|u| u.path()).map(|p| p.to_string()) else { return Ok(None) };
    if !path.to_lowercase().ends_with(".png") {
        path.push_str(".png");
    }
    Ok(Some(path))
}

/// path 落在会被云盘同步的地方时说是哪儿，见 fs::cloud_place。「桌面」「文稿」是否在同步：
/// 系统说它在 iCloud 里（NSURLIsUbiquitousItemKey），或它由文件提供者管着（扩展属性 com.apple.file-provider-domain-id）。
pub fn cloud_place(path: &Path) -> Option<String> {
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from)?;
    // 符号链接到云盘里的也算：沿最近一个存在的上级解析
    let real = path.ancestors().find_map(|a| std::fs::canonicalize(a).ok().map(|r| r.join(path.strip_prefix(a).unwrap_or(Path::new("")))));
    let synced = |dir: &Path| ubiquitous(dir) || has_xattr(dir, "com.apple.file-provider-domain-id");
    crate::fs::cloud_place(path, &home, &synced).or_else(|| real.and_then(|r| crate::fs::cloud_place(&r, &home, &synced)))
}

fn ubiquitous(dir: &Path) -> bool {
    let url = NSURL::fileURLWithPath(&NSString::from_str(&dir.to_string_lossy()));
    let mut value = None;
    if unsafe { url.getResourceValue_forKey_error(&mut value, NSURLIsUbiquitousItemKey) }.is_err() {
        return false;
    }
    value.and_then(|v| v.downcast::<NSNumber>().ok()).is_some_and(|n| n.boolValue())
}

fn has_xattr(dir: &Path, name: &str) -> bool {
    use std::os::unix::ffi::OsStrExt;
    unsafe extern "C" {
        fn getxattr(path: *const std::ffi::c_char, name: *const std::ffi::c_char, value: *mut std::ffi::c_void, size: usize, position: u32, options: i32) -> isize;
    }
    let (Ok(p), Ok(n)) = (std::ffi::CString::new(dir.as_os_str().as_bytes()), std::ffi::CString::new(name)) else { return false };
    unsafe { getxattr(p.as_ptr(), n.as_ptr(), std::ptr::null_mut(), 0, 0, 0) >= 0 }
}

/// 让 Mark 盖在 frame 上的那扇拾取层面板拿到键盘，而 Mark 仍不是前台应用（菜单栏仍是原应用的）。
/// 拾取层是不激活应用的面板（NonactivatingPanel），只有它自己是键盘窗口时，打字与 Esc 才到得了它。
/// NSH 给 overlay 设了 becomesKeyOnlyIfNeeded：点在不需要键盘的地方时面板不拿键盘，按键仍归原应用。这里改成要，
/// 再让它成为键盘窗口。不碰激活：Darwin 27 上 activateIgnoringOtherApps 不生效，也不该从用户手里抢前台。
/// frame 为全局逻辑点（左上为原点）。只认 Mark 自己的面板。返回它现在是不是键盘窗口。必须在主线程调用。
pub fn take_keyboard(frame: Rect) -> bool {
    let Some(mtm) = MainThreadMarker::new() else { return false };
    let main = objc2_core_graphics::CGDisplayBounds(objc2_core_graphics::CGMainDisplayID());
    let mut taken = false;
    for window in NSApplication::sharedApplication(mtm).windows().iter() {
        let Some(panel) = window.downcast_ref::<NSPanel>() else { continue };
        let f = panel.frame();
        // AppKit 的窗口坐标以主屏左下为原点，换成左上为原点再比
        let top = main.size.height - (f.origin.y + f.size.height);
        let same = (f.origin.x - frame.x).abs() < 1.0
            && (top - frame.y).abs() < 1.0
            && (f.size.width - frame.w).abs() < 1.0
            && (f.size.height - frame.h).abs() < 1.0;
        if !same || !panel.isVisible() || !panel.canBecomeKeyWindow() {
            continue;
        }
        if !panel.styleMask().contains(NSWindowStyleMask::NonactivatingPanel) {
            continue; // 会激活应用的面板不在这里拿键盘
        }
        panel.setBecomesKeyOnlyIfNeeded(false);
        panel.makeKeyAndOrderFront(None);
        taken = panel.isKeyWindow();
    }
    taken
}

/// 开始听：本机识别，按 langs 的次序找本机能识别的语言。
pub fn listen(langs: &[String]) -> Result<String> {
    speech::listen(langs)
}
