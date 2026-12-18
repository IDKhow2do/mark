// [INPUT]: 依赖 UI Automation（IUIAutomation、CacheRequest、ControlViewWalker、TextPattern）与 Win32 窗口、进程查询。
// [OUTPUT]: 提供 hit_test（最深元素到窗口的链）、elements_in（框内控件）、selected_text（焦点元素的选区）、selection_in（与框重合的选区）。
// [POS]: 在 win 中只读其他应用公开的界面树。拾取层挡住指针时，优先从点下的 Chromium 渲染窗口读取控件。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 丝滑：每个线程只建一次 IUIAutomation 与 CacheRequest；ElementFromPointBuildCache 与
// GetParentElementBuildCache 一次跨进程就带回全部所需属性；连接与事务超时设得很短，卡住的应用只给到窗口一层。

use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, SAFEARRAY};
use windows::Win32::System::Ole::{SafeArrayAccessData, SafeArrayDestroy, SafeArrayGetUBound, SafeArrayUnaccessData};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GA_ROOT, GW_HWNDNEXT, GWL_EXSTYLE, GetAncestor, GetWindow, GetWindowLongW, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, WS_EX_TRANSPARENT, WindowFromPoint,
};
use windows::core::{Interface, PWSTR, w};

use super::{display_at, rect_to_logical, to_physical};
use crate::Result;
use crate::types::{App, Element, Line, Point, Rect, Target, TextRead, TextSource, Window};

const MAX_CHAIN: usize = 40;
const HIT_BUDGET: Duration = Duration::from_millis(160);
// 页面初次激活时可能要穿过多层没有矩形的宿主。只在渲染窗口上给它多一点时间。
const PAGE_BUDGET: Duration = Duration::from_millis(400);
const AREA_BUDGET: Duration = Duration::from_millis(400);
const MAX_NODES: usize = 3000;
const MAX_INSIDE: usize = 40;
const CONTROLS: [UIA_CONTROLTYPE_ID; 5] =
    [UIA_ButtonControlTypeId, UIA_EditControlTypeId, UIA_CheckBoxControlTypeId, UIA_RadioButtonControlTypeId, UIA_HyperlinkControlTypeId];
const VALUE_LIMIT: usize = 200;
/// 跨进程超时（毫秒）。
const CONNECTION_TIMEOUT: u32 = 300;
const TRANSACTION_TIMEOUT: u32 = 100;

struct Uia {
    automation: IUIAutomation,
    cache: IUIAutomationCacheRequest,
    geometry: IUIAutomationCacheRequest,
    all: IUIAutomationCondition,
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
        // 长列表里先只读几何信息。只向命中分支请求名称、说明和值。
        let geometry = automation.CreateCacheRequest()?;
        for id in [UIA_ControlTypePropertyId, UIA_BoundingRectanglePropertyId, UIA_IsOffscreenPropertyId] {
            geometry.AddProperty(id)?;
        }
        let cache = geometry.Clone()?;
        for id in [
            UIA_NamePropertyId,
            UIA_AutomationIdPropertyId,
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
        let all = automation.CreateTrueCondition()?;
        Ok(Uia { automation, cache, geometry, all, walker, root })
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
        let secure = el.CachedIsPassword().map(|b| b.as_bool()).unwrap_or(true);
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
        if inside && shown && pid_of(next) != me && !pass_through(next) {
            return Some((next, true));
        }
        next = unsafe { GetWindow(next, GW_HWNDNEXT) }.ok()?;
    }
    None
}

// 置顶的鼠标穿透层（桌面水印等）和其他虚拟桌面上的隐藏窗口不接收这个点。
fn pass_through(hwnd: HWND) -> bool {
    use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
    let mut cloaked = 0u32;
    unsafe {
        GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TRANSPARENT.0 != 0
            || (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, size_of::<u32>() as u32).is_ok()
                && cloaked != 0)
    }
}

// Chromium / Electron 的页面有单独的 HWND。顶层 UIA 树可能只有几层 Pane，
// 或需要经过很多浏览器框架节点才到页面。只使用覆盖该点的可见渲染窗口。
fn renderer_at(hwnd: HWND, x: i32, y: i32) -> Option<HWND> {
    let mut after = None;
    for _ in 0..64 {
        let child = unsafe { FindWindowExW(Some(hwnd), after, w!("Chrome_RenderWidgetHostHWND"), None) }.ok()?;
        let mut r = RECT::default();
        if unsafe { IsWindowVisible(child) }.as_bool() && unsafe { GetWindowRect(child, &mut r) }.is_ok() && super::contains(&r, x, y) {
            return Some(child);
        }
        after = Some(child);
    }
    None
}

fn has_control(chain: &[Element]) -> bool {
    chain.iter().any(|e| !matches!(e.role.as_str(), "Pane" | "Window" | "Document" | "TitleBar"))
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
    let window = Window {
        title: window_title(top),
        frame: window_rect(top).unwrap_or_else(|| {
            let mut r = RECT::default();
            if unsafe { GetWindowRect(top, &mut r) }.is_ok() { rect_to_logical(r) } else { Rect::default() }
        }),
    };
    let fallback = Element { role: "Window".into(), label: window.title.clone(), frame: window.frame, ..Default::default() };
    // 被 Mark 盖住时 ElementFromPoint 只会命中 Mark，改从那扇窗口的元素往下找。
    let chain = with(|u| {
        let direct = if covered { None } else { chain_at(u, x, y).filter(|chain| !chain.is_empty()) };
        if direct.as_deref().is_some_and(has_control) {
            return direct;
        }
        if let Some(renderer) = renderer_at(top, x, y)
            && let Some(mut chain) = chain_within(u, renderer, x, y, PAGE_BUDGET)
            && has_control(&chain)
        {
            chain.push(fallback.clone());
            return Some(chain);
        }
        direct.or_else(|| chain_within(u, top, x, y, HIT_BUDGET))
    })
    .unwrap_or_default();
    let chain = if chain.is_empty() && fallback.frame.area() > 0.0 { vec![fallback] } else { chain };
    Ok(Target { app: Some(app), window: Some(window), display, chain })
}

// 一层只向目标进程发一次查询。保留没有矩形的中间节点（例如网页宿主），它们的子节点可能有界限。
fn children(u: &Uia, parent: &IUIAutomationElement, left: &mut usize, deadline: Instant) -> Vec<IUIAutomationElement> {
    if *left == 0 || Instant::now() >= deadline {
        return Vec::new();
    }
    unsafe {
        let Ok(list) = parent.FindAllBuildCache(TreeScope_Children, &u.all, &u.geometry) else { return Vec::new() };
        let count = list.Length().unwrap_or(0).clamp(0, *left as i32);
        *left -= count as usize;
        (0..count).filter_map(|i| list.GetElement(i).ok()).filter(|child| !child.CachedIsOffscreen().is_ok_and(|v| v.as_bool())).collect()
    }
}

fn bounds(el: &IUIAutomationElement) -> Option<RECT> {
    unsafe { el.CachedBoundingRectangle() }.ok().filter(|r| r.left < r.right && r.top < r.bottom)
}

fn details(u: &Uia, node: &IUIAutomationElement) -> Option<Element> {
    let full = unsafe { node.BuildUpdatedCache(&u.cache) }.ok();
    describe(full.as_ref().unwrap_or(node))
}

fn hit_area(r: Option<RECT>, x: i32, y: i32) -> Option<i64> {
    let Some(r) = r else { return Some(i64::MAX) };
    (x >= r.left && x < r.right && y >= r.top && y < r.bottom)
        .then(|| (i64::from(r.right) - i64::from(r.left)) * (i64::from(r.bottom) - i64::from(r.top)))
}

// 重叠时先找更小的可见控件，不能让排在前面的整窗容器遮住按钮。
// 一条分支只找到容器时，继续查看其余命中分支。返回链保持最深在前。
fn chain_within(u: &Uia, hwnd: HWND, x: i32, y: i32, budget: Duration) -> Option<Vec<Element>> {
    let start = unsafe { u.automation.ElementFromHandleBuildCache(hwnd, &u.geometry) }.ok()?;
    let deadline = Instant::now() + budget;
    let mut left = MAX_NODES;
    let mut stack = vec![(start, 0)];
    let mut path = Vec::new();
    let mut best = Vec::new();
    let mut best_area = i64::MAX;
    while let Some((node, depth)) = stack.pop() {
        path.truncate(depth);
        if let Some(r) = bounds(&node) {
            let Some(area) = hit_area(Some(r), x, y) else { continue };
            path.push(Some(node.clone()));
            if area < best_area || (area == best_area && path.len() > best.len()) {
                best_area = area;
                best = path.clone();
            }
        } else {
            path.push(None);
        }
        // 图标和文字是按钮或输入框的一部分，单击时保留整个可交互控件。
        let leaf = unsafe { node.CachedControlType() }.is_ok_and(|kind| CONTROLS.contains(&kind));
        if leaf || depth + 1 >= MAX_CHAIN || Instant::now() >= deadline {
            continue;
        }
        let mut next: Vec<_> = children(u, &node, &mut left, deadline)
            .into_iter()
            .filter_map(|el| hit_area(bounds(&el), x, y).map(|area| (area, el)))
            .collect();
        next.sort_by_key(|(area, _)| *area);
        stack.extend(next.into_iter().rev().map(|(_, el)| (el, depth + 1)));
    }
    Some(best.into_iter().rev().flatten().filter_map(|node| details(u, &node)).collect())
}

fn enclosed(rect: Rect, e: &Element) -> bool {
    let r = e.frame;
    !matches!(e.role.as_str(), "Window" | "Pane" | "Document" | "Group" | "TitleBar" | "Separator")
        && r.x >= rect.x - 1.0
        && r.y >= rect.y - 1.0
        && r.x + r.w <= rect.x + rect.w + 1.0
        && r.y + r.h <= rect.y + rect.h + 1.0
}

/// 按框中心选窗口，只收完整落入框内的控件。已收按钮就不再重复列出按钮里的文字。
pub(super) fn elements_in(rect: Rect) -> Vec<Element> {
    let (x, y, _) = to_physical(rect.center());
    let Some((hwnd, _)) = window_below_mark(x, y) else { return Vec::new() };
    with(|u| {
        let root = renderer_at(hwnd, x, y).unwrap_or(hwnd);
        let start = unsafe { u.automation.ElementFromHandleBuildCache(root, &u.geometry) }
            .or_else(|err| if root == hwnd { Err(err) } else { unsafe { u.automation.ElementFromHandleBuildCache(hwnd, &u.geometry) } })
            .ok()?;
        let (left_edge, top, right, bottom) = super::pixel_bounds(&super::monitors(), rect);
        let deadline = Instant::now() + AREA_BUDGET;
        let mut queue = std::collections::VecDeque::from([start]);
        let mut left = MAX_NODES;
        let mut found = Vec::new();
        while let Some(node) = queue.pop_front() {
            if found.len() >= MAX_INSIDE || Instant::now() >= deadline {
                break;
            }
            if let Some(r) = bounds(&node) {
                if r.left >= right || r.right <= left_edge || r.top >= bottom || r.bottom <= top {
                    continue;
                }
                if r.left >= left_edge - 2
                    && r.top >= top - 2
                    && r.right <= right + 2
                    && r.bottom <= bottom + 2
                    && let Some(e) = details(u, &node)
                    && enclosed(rect, &e)
                {
                    if !found.contains(&e) {
                        found.push(e);
                    }
                    continue;
                }
            }
            queue.extend(children(u, &node, &mut left, deadline));
        }
        Some(found)
    })
    .unwrap_or_default()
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_bounds_and_area_filter() {
        let button = RECT { left: -120, top: -12, right: -20, bottom: 30 };
        assert_eq!(hit_area(Some(button), -120, -12), Some(4200));
        assert_eq!(hit_area(Some(button), -20, 0), None);
        assert_eq!(hit_area(Some(button), -40, 30), None);
        assert!(hit_area(None, -50, 0) > hit_area(Some(button), -50, 0));
        let area = Rect { x: -150.0, y: 30.0, w: 300.0, h: 80.0 };
        let mut e = Element { role: "Button".into(), frame: Rect { x: -142.0, y: 44.0, w: 85.0, h: 24.0 }, ..Default::default() };
        assert!(enclosed(area, &e));
        assert!(has_control(std::slice::from_ref(&e)));
        e.frame.x = -155.0;
        assert!(!enclosed(area, &e));
        e.frame = area;
        e.role = "Pane".into();
        assert!(!enclosed(area, &e));
        assert!(!has_control(&[e, Element { role: "Window".into(), ..Default::default() }]));
    }

    // 使用独立的消息循环，避免 UIA 客户端和被测控件在同一线程里互等。
    // 只在本机显式运行此测试，窗口不激活，不读用户窗口，不发送鼠标或键盘输入。
    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn find_button_under_overlay() {
        use windows::Win32::UI::WindowsAndMessaging::*;
        use windows::core::w;
        let (send, recv) = std::sync::mpsc::sync_channel(1);
        let (stop, wait) = std::sync::mpsc::channel::<()>();
        let gui = std::thread::spawn(move || unsafe {
            let flags = WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
            let pane =
                CreateWindowExW(flags, w!("STATIC"), w!("Mark test"), WS_POPUP | WS_VISIBLE, 90, 90, 320, 140, None, None, None, None)
                    .unwrap();
            let button = CreateWindowExW(
                WS_EX_LEFT,
                w!("BUTTON"),
                w!("Mark test button"),
                WS_CHILD | WS_VISIBLE,
                28,
                28,
                152,
                42,
                Some(pane),
                None,
                None,
                None,
            )
            .unwrap();
            let cover =
                CreateWindowExW(flags, w!("STATIC"), w!("Cover"), WS_POPUP | WS_VISIBLE, 90, 90, 320, 140, None, None, None, None).unwrap();
            let mut r = RECT::default();
            GetWindowRect(button, &mut r).unwrap();
            send.send((pane.0 as usize, cover.0 as usize, (r.left + r.right) / 2, (r.top + r.bottom) / 2)).unwrap();
            let mut msg = MSG::default();
            let until = Instant::now() + Duration::from_secs(8);
            while Instant::now() < until && matches!(wait.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)) {
                while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&msg);
                }
                std::thread::sleep(Duration::from_millis(1));
            }
            let _ = DestroyWindow(cover);
            let _ = DestroyWindow(pane);
        });
        let (pane, cover, x, y) = recv.recv_timeout(Duration::from_secs(5)).unwrap();
        let top = unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) };
        let path = with(|u| chain_within(u, HWND(pane as *mut _), x, y, HIT_BUDGET)).unwrap_or_default();
        drop(stop);
        gui.join().unwrap();
        assert_eq!(top.0 as usize, cover);
        assert_eq!(path.first().map(|e| e.role.as_str()), Some("Button"), "{path:?}");
        assert_eq!(path[0].label.as_deref(), Some("Mark test button"));
    }
}
