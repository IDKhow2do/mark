// [INPUT]: 依赖 CoreGraphics 的窗口列表与显示器查询，AppKit 的 NSRunningApplication。
// [OUTPUT]: 提供 own_pid、windows_at（点下从前到后的窗口，含 Mark 自己的；按层级排，front_to_back）、content_window_at（读选区用，跳过 Mark 与整屏透明层）、WindowInfo::is_overlay、
//           display_at、display_of、app_info、running_pids、is_chromium、cf 读值小工具。
// [POS]: 在 mac 中回答「这个点在哪块屏、哪个窗口、哪个应用」。坐标即 CG 全局坐标：主屏左上为原点，单位 pt。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use objc2_app_kit::NSRunningApplication;
use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFRetained, CFString, CFType, CGPoint, CGRect};
use objc2_core_graphics::{
    CGDirectDisplayID, CGDisplayBounds, CGDisplayCopyDisplayMode, CGDisplayMode, CGGetDisplaysWithPoint, CGMainDisplayID,
    CGRectMakeWithDictionaryRepresentation, CGWindowLevelForKey, CGWindowLevelKey, CGWindowListCopyWindowInfo, CGWindowListOption,
    kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer, kCGWindowName, kCGWindowOwnerName, kCGWindowOwnerPID,
};

use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::types::{App, Display, Point, Rect};

pub(super) const DOCK: &str = "com.apple.dock";
const WINDOW_SERVER: &str = "Window Server";

/// Mark 自己的进程号。crate 链在 Mark 进程里，所以就是本进程。
pub(super) fn own_pid() -> i32 {
    std::process::id() as i32
}

pub(super) fn rect(r: CGRect) -> Rect {
    Rect { x: r.origin.x, y: r.origin.y, w: r.size.width, h: r.size.height }
}

pub(super) fn cg_point(p: Point) -> CGPoint {
    CGPoint { x: p.x, y: p.y }
}

// ---- CF 读值 ----

pub(super) fn cf_string(value: &CFType) -> Option<String> {
    value.downcast_ref::<CFString>().map(|s| s.to_string())
}

pub(super) fn cf_f64(value: &CFType) -> Option<f64> {
    value.downcast_ref::<CFNumber>().and_then(|n| n.as_f64())
}

/// CG 窗口列表里的一扇窗。
pub(super) struct WindowInfo {
    pub pid: i32,
    pub layer: i64,
    pub bounds: Rect,
    pub title: Option<String>,
    pub owner: Option<String>,
}

impl WindowInfo {
    pub fn is_menu_bar(&self) -> bool {
        self.layer == i64::from(CGWindowLevelForKey(CGWindowLevelKey::MainMenuWindowLevelKey))
    }

    /// 盖满整屏、层级在普通窗口之上的系统透明层：通知中心弹横幅时、Dock 都会铺一层。
    /// 用户看到的只是其中一小块（横幅、图标），其余地方是透明的。
    pub fn is_overlay(&self, display: &Rect) -> bool {
        self.layer > 0 && self.bounds.w >= display.w && self.bounds.h >= display.h
    }

    /// Dock 在所有普通窗口上方铺着一层盖满整屏的透明窗，它不是用户看到的界面。
    pub fn is_dock_surface(&self, display: &Rect) -> bool {
        self.bounds.w >= display.w
            && self.bounds.h >= display.h
            && NSRunningApplication::runningApplicationWithProcessIdentifier(self.pid)
                .and_then(|a| a.bundleIdentifier())
                .is_some_and(|b| b.to_string() == DOCK)
    }
}

/// 点下第一扇「用户看得见的他人界面」：跳过菜单栏、整屏透明层（Dock、通知中心）和 Mark 自己。读别的应用的选区时用。
pub(super) fn content_window_at(p: Point) -> Option<WindowInfo> {
    let display = display_at(p).frame;
    let me = own_pid();
    windows_at(p).into_iter().find(|w| w.pid != me && !w.is_menu_bar() && !w.is_overlay(&display))
}

/// 屏上可见、包含该点的窗口，从前到后。Mark 自己的窗口也在内：Mark 要能标注自己。
/// 标题（kCGWindowName）要有屏幕录制授权才拿得到，没有时为 None。
pub(super) fn windows_at(p: Point) -> Vec<WindowInfo> {
    let options = CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
    let Some(list) = CGWindowListCopyWindowInfo(options, 0) else { return Vec::new() };
    // 窗口列表是 CFDictionary 的数组，键为 CFString。
    let list: CFRetained<CFArray<CFDictionary<CFString, CFType>>> = unsafe { CFRetained::cast_unchecked(list) };
    let mut found = Vec::new();
    for dict in list.iter() {
        let get = |key: &CFString| dict.get(key);
        let number = |key: &CFString| get(key).and_then(|v| cf_f64(&v));
        let Some(pid) = number(unsafe { kCGWindowOwnerPID }).map(|n| n as i32) else { continue };
        if number(unsafe { kCGWindowAlpha }).unwrap_or(1.0) <= 0.01 {
            continue;
        }
        let Some(bounds) = get(unsafe { kCGWindowBounds }).and_then(|v| {
            let mut r = CGRect::default();
            let d = v.downcast_ref::<CFDictionary>()?;
            unsafe { CGRectMakeWithDictionaryRepresentation(Some(d), &mut r) }.then_some(rect(r))
        }) else {
            continue;
        };
        if !bounds.contains(p) {
            continue;
        }
        let window = WindowInfo {
            pid,
            layer: number(unsafe { kCGWindowLayer }).unwrap_or(0.0) as i64,
            bounds,
            title: get(unsafe { kCGWindowName }).and_then(|v| cf_string(&v)).filter(|s| !s.is_empty()),
            owner: get(unsafe { kCGWindowOwnerName }).and_then(|v| cf_string(&v)),
        };
        // Window Server 自己的窗（鼠标指针、状态指示）不是界面；它名下只留菜单栏。
        if window.owner.as_deref() == Some(WINDOW_SERVER) && !window.is_menu_bar() {
            continue;
        }
        found.push(window);
    }
    front_to_back(found)
}

/// 按用户看到的前后排：层级高的在前，同层保持窗口列表的次序（列表本是从前到后）。
/// 层级决定谁盖住谁：桌面小组件（通知中心名下、层级为负）即使在列表里排到前面，也赢不了盖在它上面的应用窗口；
/// 弹出的通知横幅层级高于普通窗口，仍在最前。
pub(super) fn front_to_back(mut windows: Vec<WindowInfo>) -> Vec<WindowInfo> {
    windows.sort_by_key(|w| std::cmp::Reverse(w.layer)); // 稳定排序：同层不换次序
    windows
}

/// 点所在的显示器；点在所有屏外时用主屏。
pub(super) fn display_at(p: Point) -> Display {
    let mut id: CGDirectDisplayID = 0;
    let mut count = 0u32;
    let ok = unsafe { CGGetDisplaysWithPoint(cg_point(p), 1, &mut id, &mut count) };
    if ok.0 != 0 || count == 0 {
        id = CGMainDisplayID();
    }
    display_of(id)
}

/// 显示器信息缓存 2 秒：读显示模式要几毫秒，悬停时不能每次都读。
pub(super) fn display_of(id: CGDirectDisplayID) -> Display {
    static CACHE: Mutex<Vec<(CGDirectDisplayID, Display, Instant)>> = Mutex::new(Vec::new());
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|(_, _, at)| at.elapsed() < Duration::from_secs(2));
    if let Some((_, d, _)) = cache.iter().find(|(i, _, _)| *i == id) {
        return d.clone();
    }
    let d = read_display(id);
    cache.push((id, d.clone(), Instant::now()));
    d
}

fn read_display(id: CGDirectDisplayID) -> Display {
    let frame = rect(CGDisplayBounds(id));
    let mode = CGDisplayCopyDisplayMode(id);
    let points = CGDisplayMode::width(mode.as_deref()) as f64;
    let pixels = CGDisplayMode::pixel_width(mode.as_deref()) as f64;
    let scale = if points > 0.0 && pixels > 0.0 { pixels / points } else { 1.0 };
    Display { id: id.to_string(), frame, scale }
}

/// 进程对应的应用名与 Bundle ID。拿不到名字时用窗口列表里的所有者名；进程名是通用宿主（nsh-macos-host、electron…）时
/// 先换成包的显示名（之后 hit_test 还可换成窗口标题）。按进程缓存 10 秒。
pub(super) fn app_info(pid: i32, fallback: Option<&str>) -> App {
    static CACHE: Mutex<Vec<(App, Instant)>> = Mutex::new(Vec::new());
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|(_, at)| at.elapsed() < Duration::from_secs(10));
    if let Some((app, _)) = cache.iter().find(|(a, _)| a.pid == i64::from(pid)) {
        return app.clone();
    }
    let app = read_app(pid, fallback);
    cache.push((app.clone(), Instant::now()));
    app
}

fn read_app(pid: i32, fallback: Option<&str>) -> App {
    let running = NSRunningApplication::runningApplicationWithProcessIdentifier(pid);
    let name = running.as_ref().and_then(|a| a.localizedName()).map(|s| s.to_string());
    let bundle = running.as_ref().and_then(|a| a.bundleIdentifier()).map(|s| s.to_string());
    let name = name.or_else(|| fallback.map(str::to_owned)).unwrap_or_else(|| format!("pid {pid}"));
    let app = App { name, pid: i64::from(pid), bundle, process: None };
    if !crate::types::is_host_name(&app.name) {
        return app;
    }
    let shown = running.as_ref().and_then(|a| a.bundleURL()).and_then(|u| u.path()).and_then(|p| bundle_display_name(&p.to_string()));
    app.named(shown.as_deref(), None)
}

/// 包的显示名：Info.plist 的 CFBundleDisplayName，没有则 CFBundleName（经 NSBundle 读，XML 与二进制 plist 都行）。
fn bundle_display_name(path: &str) -> Option<String> {
    use objc2_foundation::{NSBundle, NSString};
    let bundle = NSBundle::bundleWithPath(&NSString::from_str(path))?;
    ["CFBundleDisplayName", "CFBundleName"].iter().find_map(|key| {
        let value = bundle.objectForInfoDictionaryKey(&NSString::from_str(key))?;
        let text = value.downcast_ref::<NSString>()?.to_string();
        (!text.trim().is_empty()).then_some(text)
    })
}

pub(super) fn running_pids(bundle: &str) -> Vec<i32> {
    NSRunningApplication::runningApplicationsWithBundleIdentifier(&objc2_foundation::NSString::from_str(bundle))
        .iter()
        .map(|a| a.processIdentifier())
        .collect()
}

/// 应用包里是否带 Chromium / Electron 内核。它们要先打开无障碍树，网页元素才可见。
pub(super) fn is_chromium(pid: i32) -> bool {
    let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) else { return false };
    let Some(path) = app.bundleURL().and_then(|u| u.path()).map(|p| p.to_string()) else { return false };
    let Ok(entries) = std::fs::read_dir(std::path::Path::new(&path).join("Contents").join("Frameworks")) else { return false };
    // Chromium 系把内核打包成「<产品名> Framework.framework」（Google Chrome / Microsoft Edge / Electron …），CEF 带 chromium 字样。
    entries.flatten().any(|e| {
        let name = e.file_name().to_string_lossy().to_lowercase();
        name.ends_with(" framework.framework") || name.contains("chromium") || name.contains("electron")
    })
}
