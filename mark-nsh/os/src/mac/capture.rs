// [INPUT]: 依赖 ScreenCaptureKit 的单帧截图（排除本进程），CoreGraphics 的裁切，ImageIO 的 PNG 编码。
// [OUTPUT]: 提供 screen_allowed、whole（一整块屏的原分辨率图）、grab（内存中的局部图与它覆盖的全局范围）、
//           window（按包名与标题找回一扇窗口，单独截它）、write_png。
// [POS]: 在 mac 中按需取一帧。不录屏、不缓存；落盘走「临时文件 → 改名」。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 为什么用 ScreenCaptureKit：CGWindowListCreateImage 在 macOS 15 起已废弃并会弹警示；
// SCK 的内容过滤器能直接排除 Mark 进程的全部窗口（浮层、手柄、面板），不用先藏窗再截；
// 标注 Mark 自己时再按窗口放回把手与面板。

use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use objc2::AllocAnyThread;
use objc2::rc::Retained;
use objc2_core_foundation::{CFRetained, CFString, CFURL, CGRect};
use objc2_core_graphics::{CGImage, CGPreflightScreenCaptureAccess};
use objc2_foundation::{NSArray, NSError};
use objc2_image_io::CGImageDestination;
use objc2_screen_capture_kit::{SCContentFilter, SCScreenshotManager, SCShareableContent, SCStreamConfiguration};

use super::screen;
use crate::types::Rect;
use crate::{Error, Result};

const WAIT: Duration = Duration::from_secs(10);

pub(super) fn screen_allowed() -> bool {
    CGPreflightScreenCaptureAccess()
}

/// 把回调里的对象带回调用线程。SCK 的回调在它自己的队列上，对象此后只在调用线程使用。
struct Carry<T>(T);
unsafe impl<T> Send for Carry<T> {}

fn shareable_content() -> Result<Retained<SCShareableContent>> {
    let (tx, rx) = mpsc::channel::<Carry<std::result::Result<Retained<SCShareableContent>, String>>>();
    let block = RcBlock::new(move |content: *mut SCShareableContent, error: *mut NSError| {
        let result = match unsafe { Retained::retain(content) } {
            Some(c) => Ok(c),
            None => Err(unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_default()),
        };
        let _ = tx.send(Carry(result));
    });
    unsafe { SCShareableContent::getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler(false, true, &block) };
    match rx.recv_timeout(WAIT) {
        Ok(Carry(Ok(c))) => Ok(c),
        Ok(Carry(Err(e))) => Err(Error::new(format!("读不到可截取的屏幕：{e}"))),
        Err(_) => Err(Error::new("等待屏幕列表超时")),
    }
}

fn screenshot(filter: &SCContentFilter, config: &SCStreamConfiguration) -> Result<CFRetained<CGImage>> {
    let (tx, rx) = mpsc::channel::<Carry<std::result::Result<CFRetained<CGImage>, String>>>();
    let block = RcBlock::new(move |image: *mut CGImage, error: *mut NSError| {
        let result = match std::ptr::NonNull::new(image) {
            Some(p) => Ok(unsafe { CFRetained::retain(p) }),
            None => Err(unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_default()),
        };
        let _ = tx.send(Carry(result));
    });
    unsafe { SCScreenshotManager::captureImageWithFilter_configuration_completionHandler(filter, config, Some(&block)) };
    match rx.recv_timeout(WAIT) {
        Ok(Carry(Ok(img))) => Ok(img),
        Ok(Carry(Err(e))) => Err(Error::new(format!("截图失败：{e}"))),
        Err(_) => Err(Error::new("等待截图超时")),
    }
}

/// 截 rect 所在（按中心点）的那块屏，默认排除 Mark 进程（include_self 时保留），再裁出 rect。
/// 返回局部图和它实际覆盖的全局范围（rect 超出屏幕的部分被裁掉）。
pub(super) fn grab(rect: Rect, include_self: bool) -> Result<(CFRetained<CGImage>, Rect)> {
    let display = screen::display_at(rect.center());
    let covered = rect.intersect(&display.frame).ok_or_else(|| Error::new("截图范围不在任何屏幕上"))?;
    let (full, frame) = whole(rect.center(), include_self)?;
    // 全局 pt → 本屏像素。
    let sx = CGImage::width(Some(&full)) as f64 / frame.w;
    let sy = CGImage::height(Some(&full)) as f64 / frame.h;
    let px = CGRect {
        origin: objc2_core_foundation::CGPoint {
            x: ((covered.x - frame.x) * sx).floor(),
            y: ((covered.y - frame.y) * sy).floor(),
        },
        size: objc2_core_foundation::CGSize { width: (covered.w * sx).ceil(), height: (covered.h * sy).ceil() },
    };
    let crop = CGImage::with_image_in_rect(Some(&full), px).ok_or_else(|| Error::new("裁切截图失败"))?;
    Ok((crop, covered))
}

/// 点 at 所在的那一整块屏，原分辨率。默认排除 Mark 进程（include_self 时保留把手与面板）。
/// 返回整屏图与这块屏的全局范围。选中时冻结现场用它，grab 也由它裁出局部。
pub(super) fn whole(at: crate::types::Point, include_self: bool) -> Result<(CFRetained<CGImage>, Rect)> {
    if !screen_allowed() {
        return Err(Error::new("需要「屏幕录制」授权：系统设置 → 隐私与安全性 → 屏幕与系统音频录制"));
    }
    let display = screen::display_at(at);
    let content = shareable_content()?;
    let displays = unsafe { content.displays() };
    let target =
        displays.iter().find(|d| unsafe { d.displayID() }.to_string() == display.id).ok_or_else(|| Error::new("找不到这块屏幕"))?;
    // 总是排除 Mark 进程；include_self 时把它不盖满整屏的窗口（把手、面板）放回来，
    // 只隐去全屏透明的拾取层（连同上面的高亮、编号与输入框）。
    let me = screen::own_pid();
    let excluded: Vec<_> = unsafe { content.applications() }.iter().filter(|a| unsafe { a.processID() } == me).collect();
    let excluded = NSArray::from_retained_slice(&excluded);
    let kept: Vec<_> = if include_self {
        let full = |f: CGRect| f.size.width >= display.frame.w && f.size.height >= display.frame.h;
        unsafe { content.windows() }
            .iter()
            .filter(|w| unsafe { w.owningApplication() }.is_some_and(|a| unsafe { a.processID() } == me))
            .filter(|w| !full(unsafe { w.frame() }))
            .collect()
    } else {
        Vec::new()
    };
    let kept = NSArray::from_retained_slice(&kept);
    let filter = unsafe {
        SCContentFilter::initWithDisplay_excludingApplications_exceptingWindows(SCContentFilter::alloc(), &target, &excluded, &kept)
    };
    let scale = f64::from(unsafe { filter.pointPixelScale() }).max(1.0);
    let config = unsafe { SCStreamConfiguration::new() };
    unsafe {
        config.setWidth((display.frame.w * scale).round() as usize);
        config.setHeight((display.frame.h * scale).round() as usize);
        config.setShowsCursor(false);
    }
    let full = screenshot(&filter, &config)?;
    Ok((full, display.frame))
}

/// 按应用包名与窗口标题找一扇在屏上的普通窗口（第 0 层），单独截它：不受别的窗口遮挡，不带阴影。
/// 返回整窗原分辨率图与它的全局范围；没找到（关了、最小化了、标题变了）返回 None。拍改后图用它。
pub(super) fn window(bundle: &str, title: &str) -> Result<Option<(CFRetained<CGImage>, Rect)>> {
    if !screen_allowed() {
        return Err(Error::new("需要「屏幕录制」授权：系统设置 → 隐私与安全性 → 屏幕与系统音频录制"));
    }
    let content = shareable_content()?;
    let windows = unsafe { content.windows() };
    let found = windows.iter().find(|w| unsafe {
        w.windowLayer() == 0
            && w.owningApplication().is_some_and(|a| a.bundleIdentifier().to_string() == bundle)
            && w.title().is_some_and(|t| t.to_string() == title)
    });
    let Some(w) = found else { return Ok(None) };
    let f = unsafe { w.frame() };
    let frame = Rect { x: f.origin.x, y: f.origin.y, w: f.size.width, h: f.size.height };
    let filter = unsafe { SCContentFilter::initWithDesktopIndependentWindow(SCContentFilter::alloc(), &w) };
    let scale = f64::from(unsafe { filter.pointPixelScale() }).max(1.0);
    let config = unsafe { SCStreamConfiguration::new() };
    unsafe {
        config.setWidth((frame.w * scale).round() as usize);
        config.setHeight((frame.h * scale).round() as usize);
        config.setShowsCursor(false);
        config.setIgnoreShadowsSingleWindow(true);
    }
    Ok(Some((screenshot(&filter, &config)?, frame)))
}

/// 用 ImageIO 写 PNG：先写同目录临时文件，再改名，崩溃不留半张图。
pub(super) fn write_png(image: &CGImage, dest: &Path) -> Result<()> {
    let temp = dest.with_extension(format!("{}.tmp.png", std::process::id()));
    let url = CFURL::from_file_path(&temp).ok_or_else(|| Error::new(format!("路径无效：{}", dest.display())))?;
    let png = CFString::from_static_str("public.png");
    let ok = unsafe {
        let Some(out) = CGImageDestination::with_url(&url, &png, 1, None) else {
            return Err(Error::new(format!("无法创建图片文件：{}", dest.display())));
        };
        out.add_image(image, None);
        out.finalize()
    };
    if !ok {
        let _ = std::fs::remove_file(&temp);
        return Err(Error::new(format!("写图片失败：{}", dest.display())));
    }
    std::fs::rename(&temp, dest).map_err(|e| Error::io("无法保存图片", dest, e))
}
