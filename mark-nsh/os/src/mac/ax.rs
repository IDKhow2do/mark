// [INPUT]: 依赖 ApplicationServices 的 AXUIElement，screen 的窗口与应用查询。
// [OUTPUT]: 提供 Ax / Key（元素与可哈希键）、trusted、fetch（一次 IPC 读一个元素）、children、windows、element_at、
//           open_web_tree、menu_item_at，以及 selected_text、selection_in（原生选区）。
// [POS]: 在 mac 中封装对别的应用界面树的只读访问。hit 在它上面做悬停命中；唯一的写是给 Chromium 系打开无障碍树。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 每次跨进程询问都有超时（全局 TIMEOUT），卡住的应用最多拖这么久，hit 再把它记为「慢」暂停询问。

use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::ptr::NonNull;
use std::sync::{Mutex, Once};

use objc2_application_services::{AXCopyMultipleAttributeOptions, AXError, AXIsProcessTrusted, AXUIElement, AXValue, AXValueType};
use objc2_core_foundation::{CFArray, CFBoolean, CFNumber, CFRetained, CFString, CFType, CGPoint, CGRect, CGSize};

use super::screen;
use crate::types::{Element, Line, Point, Rect, TextRead, TextSource};

/// 单次跨进程询问的超时（秒）。悬停时宁可拿到部分结果，也不卡住界面。
const TIMEOUT: f32 = 0.1;
const VALUE_LIMIT: usize = 200;
const LABEL_LIMIT: usize = 200;

pub(super) type Ax = CFRetained<AXUIElement>;

/// 元素作哈希键：相等与哈希走 CFEqual / CFHash，同一个远端元素的不同引用视为相同。
#[derive(Clone)]
pub(super) struct Key(pub Ax);

impl PartialEq for Key {
    fn eq(&self, other: &Self) -> bool {
        *self.0 == *other.0
    }
}
impl Eq for Key {}
impl Hash for Key {
    fn hash<H: Hasher>(&self, state: &mut H) {
        (*self.0).hash(state)
    }
}

pub(super) fn trusted() -> bool {
    unsafe { AXIsProcessTrusted() }
}

/// 设一次全局超时：对系统级元素设置即作用于本进程全部 AX 询问。
fn setup() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| unsafe {
        AXUIElement::new_system_wide().set_messaging_timeout(TIMEOUT);
    });
}

pub(super) fn application(pid: i32) -> Ax {
    setup();
    unsafe { AXUIElement::new_application(pid) }
}

fn system_wide() -> Ax {
    setup();
    unsafe { AXUIElement::new_system_wide() }
}

fn name(s: &'static str) -> CFRetained<CFString> {
    CFString::from_static_str(s)
}

/// 慢：应用没在超时内回答。调用方据此暂停询问它。
#[derive(Debug)]
pub(super) struct Slow;

fn check(err: AXError) -> Result<bool, Slow> {
    match err {
        AXError::Success => Ok(true),
        AXError::CannotComplete => Err(Slow),
        _ => Ok(false),
    }
}

fn attr(el: &AXUIElement, key: &'static str) -> Option<CFRetained<CFType>> {
    let mut out: *const CFType = std::ptr::null();
    let err = unsafe { el.copy_attribute_value(&name(key), NonNull::from(&mut out)) };
    if err != AXError::Success || out.is_null() {
        return None;
    }
    Some(unsafe { CFRetained::from_raw(NonNull::new_unchecked(out as *mut CFType)) })
}

fn attr_string(el: &AXUIElement, key: &'static str) -> Option<String> {
    attr(el, key).and_then(|v| text(&v))
}

fn attr_element(el: &AXUIElement, key: &'static str) -> Option<Ax> {
    attr(el, key).and_then(|v| v.downcast::<AXUIElement>().ok())
}

fn text(value: &CFType) -> Option<String> {
    screen::cf_string(value).map(|s| s.trim().to_owned()).filter(|s| !s.is_empty())
}

fn ax_value<T: Default>(value: &CFType, kind: AXValueType) -> Option<T> {
    let v = value.downcast_ref::<AXValue>()?;
    let mut out = T::default();
    unsafe { v.value(kind, NonNull::from(&mut out).cast()) }.then_some(out)
}

fn clip(s: &str, limit: usize) -> String {
    let one_line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    one_line.chars().take(limit).collect()
}

/// 元素的当前值转成文字：字符串原样，数字与布尔转成字面量。
fn value_text(value: &CFType) -> Option<String> {
    if let Some(s) = screen::cf_string(value) {
        return Some(s);
    }
    if let Some(b) = value.downcast_ref::<CFBoolean>() {
        return Some(b.as_bool().to_string());
    }
    value
        .downcast_ref::<CFNumber>()
        .and_then(|n| n.as_f64())
        .map(|n| if n.fract() == 0.0 { format!("{}", n as i64) } else { n.to_string() })
}

// ============================================================================
//  一次 IPC 读一个元素
// ============================================================================

const FIELDS: [&str; 13] = [
    "AXRole",
    "AXSubrole",
    "AXTitle",
    "AXDescription",
    "AXValue",
    "AXIdentifier",
    "AXPosition",
    "AXSize",
    "AXPlaceholderValue",
    "AXHelp",
    "AXParent",
    "AXDOMIdentifier",
    "AXDOMClassList",
];
/// DOM class 至多记几个（网页上常见一长串工具类）。
const CLASS_LIMIT: usize = 8;

/// 一个元素读到的全部：可导出的 Element（无角色或无大小为 None）、角色、父元素。
pub(super) struct Fetched {
    pub element: Option<Element>,
    pub role: Option<String>,
    pub parent: Option<Ax>,
}

/// 用 AXUIElementCopyMultipleAttributeValues 一次读完。缺的属性在数组里是 AXError 值，按缺省处理。
pub(super) fn fetch(el: &AXUIElement) -> Result<Fetched, Slow> {
    let names: Vec<CFRetained<CFString>> = FIELDS.iter().map(|s| name(s)).collect();
    let refs: Vec<&CFString> = names.iter().map(|n| &**n).collect();
    let keys = CFArray::from_objects(&refs);
    let mut out: *const CFArray = std::ptr::null();
    let err = unsafe { el.copy_multiple_attribute_values(keys.as_opaque(), AXCopyMultipleAttributeOptions(0), NonNull::from(&mut out)) };
    if !check(err)? || out.is_null() {
        return Ok(Fetched { element: None, role: None, parent: None });
    }
    let values: CFRetained<CFArray<CFType>> = unsafe { CFRetained::from_raw(NonNull::new_unchecked(out as *mut CFArray<CFType>)) };
    let get = |i: usize| values.get(i);
    let role = get(0).and_then(|v| text(&v));
    let secure = get(1).and_then(|v| text(&v)).as_deref() == Some("AXSecureTextField");
    let parent = get(10).and_then(|v| v.downcast::<AXUIElement>().ok());
    let position: Option<CGPoint> = get(6).and_then(|v| ax_value(&v, AXValueType::CGPoint));
    let size: Option<CGSize> = get(7).and_then(|v| ax_value(&v, AXValueType::CGSize));
    let frame = match (position, size) {
        (Some(p), Some(s)) if s.width > 0.0 && s.height > 0.0 => Some(Rect { x: p.x, y: p.y, w: s.width, h: s.height }),
        _ => None,
    };
    let element = match (&role, frame) {
        (Some(role), Some(frame)) => {
            let raw_value = if secure { None } else { get(4).and_then(|v| value_text(&v)).filter(|s| !s.trim().is_empty()) };
            // 「它叫什么」：标题 > 说明 > 静态文字的值 > 占位提示 > 帮助。
            let static_text = matches!(role.as_str(), "AXStaticText" | "AXHeading");
            let label = get(2)
                .and_then(|v| text(&v))
                .or_else(|| get(3).and_then(|v| text(&v)))
                .or_else(|| if static_text { raw_value.clone() } else { None })
                .or_else(|| get(8).and_then(|v| text(&v)))
                .or_else(|| get(9).and_then(|v| text(&v)))
                .map(|s| clip(&s, LABEL_LIMIT));
            let value = if static_text { None } else { raw_value.map(|s| s.chars().take(VALUE_LIMIT).collect()) };
            let dom_id = get(11).and_then(|v| text(&v));
            let dom_classes = get(12)
                .and_then(|v| v.downcast::<CFArray>().ok())
                .map(|list| {
                    let list: CFRetained<CFArray<CFType>> = unsafe { CFRetained::cast_unchecked(list) };
                    list.iter().filter_map(|c| text(&c)).take(CLASS_LIMIT).collect::<Vec<_>>()
                })
                .filter(|c| !c.is_empty());
            let identifier = get(5).and_then(|v| text(&v));
            Some(Element { role: role.clone(), label, value, identifier, dom_id, dom_classes, frame, ..Default::default() })
        }
        _ => None,
    };
    Ok(Fetched { element, role, parent })
}

/// 前 limit 个子元素（AXUIElementCopyAttributeValues 只取一段，大表格不整表传过来）。
pub(super) fn children(el: &AXUIElement, limit: usize) -> Result<Vec<Ax>, Slow> {
    attr_elements(el, "AXChildren", limit)
}

/// 应用的前 limit 扇窗口（element_at 返回空时用于回落搜索匹配窗口）。
pub(super) fn windows(app: &AXUIElement, limit: usize) -> Result<Vec<Ax>, Slow> {
    attr_elements(app, "AXWindows", limit)
}

fn attr_elements(el: &AXUIElement, key: &'static str, limit: usize) -> Result<Vec<Ax>, Slow> {
    let mut out: *const CFArray = std::ptr::null();
    let err = unsafe { el.copy_attribute_values(&name(key), 0, limit as isize, NonNull::from(&mut out)) };
    if !check(err)? || out.is_null() {
        return Ok(Vec::new());
    }
    let array: CFRetained<CFArray<CFType>> = unsafe { CFRetained::from_raw(NonNull::new_unchecked(out as *mut CFArray<CFType>)) };
    Ok(array.iter().filter_map(|v| v.downcast::<AXUIElement>().ok()).collect())
}

/// 应用自己的命中：该应用在点下的最深元素。
pub(super) fn element_at(app: &AXUIElement, p: Point) -> Result<Option<Ax>, Slow> {
    let mut out: *const AXUIElement = std::ptr::null();
    let err = unsafe { app.copy_element_at_position(p.x as f32, p.y as f32, NonNull::from(&mut out)) };
    if !check(err)? || out.is_null() {
        return Ok(None);
    }
    Ok(Some(unsafe { CFRetained::from_raw(NonNull::new_unchecked(out as *mut AXUIElement)) }))
}

pub(super) fn pid_of(el: &AXUIElement) -> Option<i32> {
    let mut pid = 0;
    (unsafe { el.pid(NonNull::from(&mut pid)) } == AXError::Success && pid > 0).then_some(pid)
}

// ============================================================================
//  Chromium / Electron：打开网页的无障碍树
// ============================================================================

/// 每个进程只开一次，在后台线程里开、不等：Chromium 开树时会同步建树，可能要几十毫秒，不能卡住悬停。
/// 开头几次悬停可能只到外层，树建好后自然变深。
/// AXManualAccessibility 是 Electron 认的开关，对其他应用无害；AXEnhancedUserInterface 只给 Chromium 系，
/// 它会让个别窗口管理器的动画变慢，所以不对普通应用开。
pub(super) fn open_web_tree(pid: i32) {
    static OPENED: Mutex<Option<HashSet<i32>>> = Mutex::new(None);
    let mut guard = OPENED.lock().unwrap_or_else(|p| p.into_inner());
    if !guard.get_or_insert_with(HashSet::new).insert(pid) {
        return;
    }
    drop(guard);
    std::thread::spawn(move || {
        let app = application(pid);
        let yes: &CFType = CFBoolean::new(true);
        unsafe { app.set_attribute_value(&name("AXManualAccessibility"), yes) };
        if screen::is_chromium(pid) {
            unsafe { app.set_attribute_value(&name("AXEnhancedUserInterface"), yes) };
        }
    });
}

/// 菜单栏由系统合成：依次问前台应用（它的菜单）、菜单栏窗口的主人、控制中心与 SystemUIServer。
/// 不问系统级元素：系统级命中按窗口层级找，点上若盖着 Mark 自己的窗口（把手、面板在菜单栏之上一层），
/// 辅助功能会在这条后台线程上直接调进 Mark 自己的界面（同一进程不走跨进程消息），与主线程上的界面更新撞车。
pub(super) fn menu_item_at(p: Point, owner: i32) -> Option<Ax> {
    let is_menu = |el: &AXUIElement| matches!(attr_string(el, "AXRole").as_deref(), Some("AXMenuBarItem" | "AXMenuExtra"));
    let mut pids = Vec::new();
    if let Some(app) = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication() {
        pids.push(app.processIdentifier());
    }
    pids.push(owner);
    for bundle in ["com.apple.controlcenter", "com.apple.systemuiserver"] {
        pids.extend(screen::running_pids(bundle));
    }
    pids.into_iter()
        .filter(|pid| *pid != screen::own_pid())
        .find_map(|pid| element_at(&application(pid), p).ok().flatten().filter(|e| is_menu(e)))
}

// ============================================================================
//  选中的文字
// ============================================================================

fn selected_bounds(el: &AXUIElement) -> Option<Rect> {
    let range = attr(el, "AXSelectedTextRange")?;
    let mut out: *const CFType = std::ptr::null();
    let err = unsafe { el.copy_parameterized_attribute_value(&name("AXBoundsForRange"), &range, NonNull::from(&mut out)) };
    if err != AXError::Success || out.is_null() {
        return None;
    }
    let value = unsafe { CFRetained::from_raw(NonNull::new_unchecked(out as *mut CFType)) };
    let r: CGRect = ax_value(&value, AXValueType::CGRect)?;
    (r.size.width > 0.0 && r.size.height > 0.0).then_some(screen::rect(r))
}

/// 从 el 往上最多 6 层找非空选区。密码框不读。
fn selection_from(start: Option<Ax>, within: Option<Rect>) -> Option<TextRead> {
    let mut current = start;
    for _ in 0..6 {
        let el = current?;
        if attr_string(&el, "AXSubrole").as_deref() == Some("AXSecureTextField") {
            return None;
        }
        if let Some(text) = attr(&el, "AXSelectedText").and_then(|v| screen::cf_string(&v)).filter(|s| !s.trim().is_empty()) {
            let bounds = selected_bounds(&el);
            if let Some(target) = within {
                // 选区必须与框足够重合，否则是同窗口里的旧选区。
                if !bounds.is_some_and(|b| target.matches_selection(&b)) {
                    return None;
                }
            }
            let lines = bounds.map(|frame| vec![Line { text: text.clone(), frame, cuts: None }]).unwrap_or_default();
            return Some(TextRead { text, source: TextSource::Selection, lines });
        }
        current = attr_element(&el, "AXParent");
    }
    None
}

/// 前台应用的选区。依次问：激活的应用、系统级焦点应用、指针下最前的他人窗口。跳过 Mark 自己。
/// 系统级焦点有时停在非激活面板（悬浮窗）的主人上，所以不能只问它。
pub(super) fn selected_text(pointer: Point) -> Option<TextRead> {
    if !trusted() {
        return None;
    }
    let mut pids = Vec::new();
    if let Some(app) = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication() {
        pids.push(app.processIdentifier());
    }
    if let Some(pid) = attr_element(&system_wide(), "AXFocusedApplication").and_then(|a| pid_of(&a)) {
        pids.push(pid);
    }
    if let Some(w) = screen::content_window_at(pointer) {
        pids.push(w.pid);
    }
    let mut seen = HashSet::new();
    pids.into_iter().filter(|pid| *pid != screen::own_pid() && seen.insert(*pid)).find_map(|pid| {
        let app = application(pid);
        selection_from(attr_element(&app, "AXFocusedUIElement"), None)
            .or_else(|| selection_from(element_at(&app, pointer).ok().flatten(), None))
    })
}

/// 与 rect 重合的原生选区：先问框中心下的元素，再问该应用的焦点元素。
pub(super) fn selection_in(rect: Rect) -> Option<TextRead> {
    if !trusted() {
        return None;
    }
    let center = rect.center();
    let w = screen::content_window_at(center)?;
    let app = application(w.pid);
    selection_from(element_at(&app, center).ok().flatten(), Some(rect))
        .or_else(|| selection_from(attr_element(&app, "AXFocusedUIElement"), Some(rect)))
}
