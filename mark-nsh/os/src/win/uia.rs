// [INPUT]: 依赖 UI Automation（IUIAutomation、CacheRequest、ControlViewWalker、TextPattern）与 Win32 窗口、进程查询。
// [OUTPUT]: 提供 hit_test（最深元素到窗口的链）、selected_text（焦点元素的选区）、selection_in（与框重合的选区）。
// [POS]: 在 win 中读别的应用的界面树。只读。Chromium / Electron 原生暴露 UIA，无需额外开关。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 丝滑：每个线程只建一次 IUIAutomation 与 CacheRequest；ElementFromPointBuildCache 与
// GetParentElementBuildCache 一次跨进程就带回全部所需属性；连接与事务超时设得很短，卡住的应用只给到窗口一层。

use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, SAFEARRAY};
use windows::Win32::System::Ole::{SafeArrayAccessData, SafeArrayDestroy, SafeArrayGetUBound, SafeArrayUnaccessData};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::{
    GA_ROOT, GW_HWNDNEXT, GetAncestor, GetWindow, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    WindowFromPoint,
};
use windows::core::{Interface, PWSTR};

use super::{display_at, rect_to_logical, to_physical};
use crate::Result;
use crate::types::{App, Element, Line, Point, Rect, Target, TextRead, TextSource, Window};

const MAX_CHAIN: usize = 40;
const VALUE_LIMIT: usize = 200;
/// 跨进程超时（毫秒）。
const CONNECTION_TIMEOUT: u32 = 300;
const TRANSACTION_TIMEOUT: u32 = 100;

struct Uia {
    automation: IUIAutomation,
    cache: IUIAutomationCacheRequest,
    walker: IUIAutomationTreeWalker,
    root: IUIAutomationElement,
}

thread_local! {
    static UIA: Option<Uia> = make().ok();
}

fn make() -> windows::core::Result<Uia> {
    unsafe {
        // 已是单线程套间时返回 RPC_E_CHANGED_MODE，照常可用。
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        if let Ok(a2) = automation.cast::<IUIAutomation2>() {
            let _ = a2.SetConnectionTimeout(CONNECTION_TIMEOUT);
            let _ = a2.SetTransactionTimeout(TRANSACTION_TIMEOUT);
        }
        let cache = automation.CreateCacheRequest()?;
        for id in [
            UIA_ControlTypePropertyId,
            UIA_NamePropertyId,
            UIA_AutomationIdPropertyId,
            UIA_BoundingRectanglePropertyId,
            UIA_ProcessIdPropertyId,
            UIA_IsPasswordPropertyId,
            UIA_NativeWindowHandlePropertyId,
            UIA_HelpTextPropertyId,
            UIA_ValueValuePropertyId,
        ] {
            cache.AddProperty(id)?;
        }
        cache.AddPattern(UIA_ValuePatternId)?;
        let walker = automation.ControlViewWalker()?;
        let root = automation.GetRootElement()?;
        Ok(Uia { automation, cache, walker, root })
    }
}

fn with<T>(f: impl FnOnce(&Uia) -> Option<T>) -> Option<T> {
    UIA.with(|u| u.as_ref().and_then(f))
}

/// ControlType 的系统原名（UIA_ButtonControlTypeId → "Button"）。
fn control_type(id: UIA_CONTROLTYPE_ID) -> String {
    const NAMES: [&str; 41] = [
        "Button",
        "Calendar",
        "CheckBox",
        "ComboBox",
        "Edit",
        "Hyperlink",
        "Image",
        "ListItem",
        "List",
        "Menu",
        "MenuBar",
        "MenuItem",
        "ProgressBar",
        "RadioButton",
        "ScrollBar",
        "Slider",
        "Spinner",
        "StatusBar",
        "Tab",
        "TabItem",
        "Text",
        "ToolBar",
        "ToolTip",
        "Tree",
        "TreeItem",
        "Custom",
        "Group",
        "Thumb",
        "DataGrid",
        "DataItem",
        "Document",
        "SplitButton",
        "Window",
        "Pane",
        "Header",
        "HeaderItem",
        "Table",
        "TitleBar",
        "Separator",
        "SemanticZoom",
        "AppBar",
    ];
    let index = id.0 - UIA_ButtonControlTypeId.0;
    NAMES.get(index as usize).map(|s| s.to_string()).unwrap_or_else(|| format!("ControlType{}", id.0))
}

fn text(b: windows::core::Result<windows::core::BSTR>) -> Option<String> {
    b.ok().map(|s| s.display().to_string().trim().to_owned()).filter(|s| !s.is_empty())
}

fn describe(el: &IUIAutomationElement) -> Option<Element> {
    unsafe {
        let r = el.CachedBoundingRectangle().ok()?;
        if r.right <= r.left || r.bottom <= r.top {
            return None;
        }
        let role = control_type(el.CachedControlType().ok()?);
        let secure = el.CachedIsPassword().map(|b| b.as_bool()).unwrap_or(false);
        let value = if secure {
            None
        } else {
            el.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).ok().and_then(|v| text(v.CachedValue()))
        };
        let label = text(el.CachedName()).or_else(|| text(el.CachedHelpText()));
        let value = if role == "Text" { None } else { value.map(|s| s.chars().take(VALUE_LIMIT).collect()) };
        Some(Element { role, label, value, identifier: text(el.CachedAutomationId()), frame: rect_to_logical(r), ..Default::default() })
    }
}

/// 可执行文件路径 → (显示名, 文件名)。显示名取不带扩展名的文件名，如 chrome。
fn process_names(pid: u32) -> (String, Option<String>) {
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return (format!("pid {pid}"), None) };
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = windows::Win32::Foundation::CloseHandle(handle);
        if !ok {
            return (format!("pid {pid}"), None);
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let file = std::path::Path::new(&path).file_name().map(|f| f.to_string_lossy().into_owned());
        let stem =
            std::path::Path::new(&path).file_stem().map(|f| f.to_string_lossy().into_owned()).unwrap_or_else(|| format!("pid {pid}"));
        (stem, file)
    }
}

fn window_title(hwnd: HWND) -> Option<String> {
    let mut buf = [0u16; 512];
    let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
    (n > 0).then(|| String::from_utf16_lossy(&buf[..n as usize])).filter(|s| !s.trim().is_empty())
}

fn window_rect(hwnd: HWND) -> Option<Rect> {
    use windows::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
    let mut r = RECT::default();
    unsafe { DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut _, size_of::<RECT>() as u32) }.ok()?;
    Some(rect_to_logical(r))
}

fn pid_of(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

/// 点下第一扇不属于 Mark 的顶层窗口，及它是否被 Mark 盖着。Mark 的拾取层盖满整屏、接着指针，
/// WindowFromPoint 只会给它；这时沿 Z 序往下找第一扇可见、未最小化、包含该点的他人窗口。
fn window_below_mark(x: i32, y: i32) -> Option<(HWND, bool)> {
    let me = std::process::id();
    let top = unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) };
    if top.0.is_null() {
        return None;
    }
    if pid_of(top) != me {
        return Some((top, false));
    }
    let mut next = unsafe { GetWindow(top, GW_HWNDNEXT) }.ok()?;
    for _ in 0..512 {
        let mut r = RECT::default();
        let inside = unsafe { GetWindowRect(next, &mut r) }.is_ok() && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
        let shown = unsafe { IsWindowVisible(next) }.as_bool() && !unsafe { IsIconic(next) }.as_bool();
        if inside && shown && pid_of(next) != me {
            return Some((next, true));
        }
        next = unsafe { GetWindow(next, GW_HWNDNEXT) }.ok()?;
    }
    None
}

pub(super) fn hit_test(p: Point) -> Result<Target> {
    let display = display_at(p);
    let (x, y, _) = to_physical(p);
    let Some((top, covered)) = window_below_mark(x, y) else {
        return Ok(Target { app: None, window: None, display, chain: Vec::new() });
    };
    let pid = pid_of(top);
    let (name, bundle) = process_names(pid);
    let app = App { name, pid: i64::from(pid), bundle, process: None };
    let window = Window { title: window_title(top), frame: window_rect(top).unwrap_or_default() };
    let fallback = Element { role: "Window".into(), label: window.title.clone(), frame: window.frame, ..Default::default() };
    // 被 Mark 盖住时 ElementFromPoint 只会命中 Mark，改从那扇窗口的元素往下找。
    let chain = with(|u| if covered { chain_within(u, top, x, y) } else { chain_at(u, x, y) }).unwrap_or_default();
    let chain = if chain.is_empty() { vec![fallback] } else { chain };
    Ok(Target { app: Some(app), window: Some(window), display, chain })
}

/// 从窗口的元素往下，逐层取包含该点的子元素直到最深；返回最深在前的链。12 ms 预算，超时交出已有的部分。
fn chain_within(u: &Uia, hwnd: HWND, x: i32, y: i32) -> Option<Vec<Element>> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(12);
    let contains = |el: &IUIAutomationElement| {
        unsafe { el.CachedBoundingRectangle() }.is_ok_and(|r| x >= r.left && x < r.right && y >= r.top && y < r.bottom)
    };
    unsafe {
        let mut current = u.automation.ElementFromHandleBuildCache(hwnd, &u.cache).ok()?;
        let mut path = Vec::new();
        'down: for _ in 0..MAX_CHAIN {
            if let Some(e) = describe(&current) {
                path.push(e);
            }
            let mut child = u.walker.GetFirstChildElementBuildCache(&current, &u.cache).ok();
            while let Some(c) = child {
                if std::time::Instant::now() > deadline {
                    break 'down;
                }
                if contains(&c) {
                    current = c;
                    continue 'down;
                }
                child = u.walker.GetNextSiblingElementBuildCache(&c, &u.cache).ok();
            }
            break;
        }
        path.reverse();
        Some(path)
    }
}

/// 点下最深元素，沿 ControlViewWalker 往上直到顶层窗口（不含桌面根）。超时就交出已有的部分。
fn chain_at(u: &Uia, x: i32, y: i32) -> Option<Vec<Element>> {
    unsafe {
        let mut current = u.automation.ElementFromPointBuildCache(POINT { x, y }, &u.cache).ok()?;
        let mut chain = Vec::new();
        for _ in 0..MAX_CHAIN {
            if u.automation.CompareElements(&current, &u.root).map(|b| b.as_bool()).unwrap_or(true) {
                break;
            }
            if let Some(e) = describe(&current) {
                chain.push(e);
            }
            let hwnd = current.CachedNativeWindowHandle().unwrap_or_default();
            if !hwnd.0.is_null() && GetAncestor(hwnd, GA_ROOT) == hwnd {
                break;
            }
            match u.walker.GetParentElementBuildCache(&current, &u.cache) {
                Ok(parent) => current = parent,
                Err(_) => break,
            }
        }
        Some(chain)
    }
}

// ============================================================================
//  选区：TextPattern
// ============================================================================

/// SAFEARRAY 里的 double 序列 [左, 上, 宽, 高]*n → 外接矩形（物理像素）。
fn union_of(array: *mut SAFEARRAY) -> Option<RECT> {
    if array.is_null() {
        return None;
    }
    unsafe {
        let upper = SafeArrayGetUBound(array, 1).ok()?;
        let mut data: *mut core::ffi::c_void = std::ptr::null_mut();
        SafeArrayAccessData(array, &mut data).ok()?;
        let values = std::slice::from_raw_parts(data as *const f64, (upper + 1).max(0) as usize);
        let mut out: Option<RECT> = None;
        for q in values.as_chunks::<4>().0 {
            let r = RECT { left: q[0] as i32, top: q[1] as i32, right: (q[0] + q[2]) as i32, bottom: (q[1] + q[3]) as i32 };
            out = Some(match out {
                Some(o) => {
                    RECT { left: o.left.min(r.left), top: o.top.min(r.top), right: o.right.max(r.right), bottom: o.bottom.max(r.bottom) }
                }
                None => r,
            });
        }
        let _ = SafeArrayUnaccessData(array);
        let _ = SafeArrayDestroy(array);
        out
    }
}

/// 从 el 往上最多 6 层找带 TextPattern 且有非空选区的元素。密码框不读。
fn selection_from(u: &Uia, start: IUIAutomationElement, within: Option<Rect>) -> Option<TextRead> {
    unsafe {
        let mut current = start;
        for _ in 0..6 {
            if current.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false) {
                return None;
            }
            if let Ok(pattern) = current.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                && let Ok(ranges) = pattern.GetSelection()
            {
                let mut parts = Vec::new();
                let mut lines = Vec::new();
                for i in 0..ranges.Length().unwrap_or(0) {
                    let Ok(range) = ranges.GetElement(i) else { continue };
                    let Some(t) = text(range.GetText(-1)) else { continue };
                    if let Some(r) = range.GetBoundingRectangles().ok().and_then(union_of) {
                        lines.push(Line { text: t.clone(), frame: rect_to_logical(r), cuts: None });
                    }
                    parts.push(t);
                }
                if !parts.is_empty() {
                    if let Some(target) = within {
                        // 选区必须与框足够重合，否则是同窗口里的旧选区。
                        let ok = lines.iter().any(|l| target.matches_selection(&l.frame));
                        if !ok {
                            return None;
                        }
                    }
                    return Some(TextRead { text: parts.join("\n"), source: TextSource::Selection, lines });
                }
            }
            current = u.walker.GetParentElement(&current).ok()?;
        }
        None
    }
}

pub(super) fn selected_text() -> Option<TextRead> {
    with(|u| {
        let focused = unsafe { u.automation.GetFocusedElement() }.ok()?;
        if unsafe { focused.CurrentProcessId() }.ok()? as u32 == std::process::id() {
            return None;
        }
        selection_from(u, focused, None)
    })
}

pub(super) fn selection_in(rect: Rect) -> Option<TextRead> {
    let (x, y, _) = to_physical(rect.center());
    with(|u| {
        let at = unsafe { u.automation.ElementFromPoint(POINT { x, y }) }.ok()?;
        if unsafe { at.CurrentProcessId() }.ok()? as u32 == std::process::id() {
            return None;
        }
        selection_from(u, at, Some(rect)).or_else(|| {
            let focused = unsafe { u.automation.GetFocusedElement() }.ok()?;
            selection_from(u, focused, Some(rect))
        })
    })
}
