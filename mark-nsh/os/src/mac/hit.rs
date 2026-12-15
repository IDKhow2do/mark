// [INPUT]: 依赖 ax 的单元素读取与命中，screen 的窗口、显示器与应用查询。
// [OUTPUT]: 提供 hit_test：点下最深元素到窗口的整条链，以及它的应用、窗口与显示器；
//           elements_in：完整落在框里的元素（至多 20 个，限时 150ms）。
// [POS]: 在 mac 中承担悬停路径。每次移动指针都会调用，所以带缓存、时间预算和慢应用熔断。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 为什么按应用问、不问系统级元素：先用 CG 窗口列表找到点下最前的他人窗口，再问那个应用自己的元素树。
// Mark 自己的窗口（全屏拾取层、把手、面板）一律跳过：Mark 的界面由界面层用自己的组件树解析，
// 拾取层盖满整屏，不跳过就永远只能命中它；向本进程发 AX 询问还可能等主线程而卡住。
//
// 丝滑的三条保证：
//   1. 元素信息按元素缓存 NODE_TTL：在同一片界面里移动，祖先链几乎全走缓存，只读新碰到的元素。
//   2. 往下搜的时间预算 BUDGET：超时就交出目前最好的结果，下一次悬停接着在更热的缓存上搜。
//   3. 应用超时（kAXErrorCannotComplete）即记为慢，SLOW_PAUSE 内只给窗口一层，不再询问它。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::ax::{self, Ax, Fetched, Key, Slow};
use super::screen::{self, WindowInfo};
use crate::types::{App, Element, Point, Rect, Target, Window};

const BUDGET: Duration = Duration::from_millis(6);
const NODE_TTL: Duration = Duration::from_millis(3000);
const SLOW_PAUSE: Duration = Duration::from_secs(2);
/// 链最多几层（最深元素往上）。
const MAX_CHAIN: usize = 40;
/// 往下搜时最深几层、每个元素最多看几个子元素。
const SEARCH_DEPTH: usize = 48;
const CHILD_LIMIT: usize = 200;
/// 缓存超过这么多元素就整体清空，防止无限长大。
const CACHE_LIMIT: usize = 20_000;

struct Node {
    element: Option<Element>,
    role: Option<String>,
    parent: Option<Ax>,
    at: Instant,
}

struct Cache {
    nodes: HashMap<Key, Node>,
    children: HashMap<Key, (Vec<Ax>, Instant)>,
    slow: HashMap<i32, Instant>,
}

// AXUIElement 是 CF 对象，AX 客户端 API 可在任意线程调用；缓存只在锁内使用。
unsafe impl Send for Cache {}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

impl Cache {
    fn trim(&mut self) {
        if self.nodes.len() + self.children.len() > CACHE_LIMIT {
            self.nodes.clear();
            self.children.clear();
        }
    }

    fn node(&mut self, el: &Ax) -> Result<&Node, Slow> {
        let key = Key(el.clone());
        let fresh = self.nodes.get(&key).is_some_and(|n| n.at.elapsed() < NODE_TTL);
        if !fresh {
            let Fetched { element, role, parent } = ax::fetch(el)?;
            self.nodes.insert(key.clone(), Node { element, role, parent, at: Instant::now() });
        }
        Ok(&self.nodes[&key])
    }

    fn kids(&mut self, el: &Ax) -> Result<Vec<Ax>, Slow> {
        let key = Key(el.clone());
        if let Some((kids, at)) = self.children.get(&key)
            && at.elapsed() < NODE_TTL
        {
            return Ok(kids.clone());
        }
        let kids = ax::children(el, CHILD_LIMIT)?;
        self.children.insert(key, (kids.clone(), Instant::now()));
        Ok(kids)
    }

    fn frame(&mut self, el: &Ax) -> Result<Option<Rect>, Slow> {
        Ok(self.node(el)?.element.as_ref().map(|e| e.frame))
    }

    /// 从 start 起深度优先，只进包含该点的子元素，找面积最小的（同面积取更深的）。
    /// 应用的命中常停在容器上，或命中一层透明的全窗遮罩（Electron 常见），真正的内容在它的兄弟里。
    /// 到 deadline 就交出目前最好的。
    fn search(&mut self, start: Ax, p: Point, deadline: Instant) -> Result<(Ax, f64), Slow> {
        let start_area = self.frame(&start)?.map(|f| f.area()).unwrap_or(f64::INFINITY);
        let mut best = (start_area, 0usize, start.clone());
        let mut stack = vec![(start, 0usize)];
        while let Some((el, depth)) = stack.pop() {
            if Instant::now() >= deadline {
                break;
            }
            if depth >= SEARCH_DEPTH {
                continue;
            }
            let mut inside = Vec::new();
            for child in self.kids(&el)? {
                if let Some(f) = self.frame(&child)?.filter(|f| f.contains(p)) {
                    inside.push((f.area(), child));
                }
            }
            // 小的先搜：压栈时倒序，面积最小的最先弹出。
            inside.sort_by(|a, b| b.0.total_cmp(&a.0));
            for (area, child) in inside {
                if area < best.0 || (area == best.0 && depth + 1 > best.1) {
                    best = (area, depth + 1, child.clone());
                }
                stack.push((child, depth + 1));
            }
        }
        Ok((best.2, best.0))
    }

    /// 从 deepest 往上到窗口（含）。到应用节点就停（菜单栏里的元素没有窗口）。
    /// 最深元素总是重读一次，保证高亮框跟得上滚动。
    fn chain(&mut self, deepest: Ax) -> Result<(Vec<Element>, Option<Ax>), Slow> {
        self.nodes.remove(&Key(deepest.clone()));
        let mut chain: Vec<Element> = Vec::new();
        let mut window = None;
        let mut current = Some(deepest);
        while let Some(el) = current {
            if chain.len() >= MAX_CHAIN {
                break;
            }
            let node = self.node(&el)?;
            let role = node.role.clone();
            let parent = node.parent.clone();
            if role.as_deref() == Some("AXApplication") {
                break;
            }
            if let Some(e) = &node.element
                && chain.last() != Some(e)
            {
                chain.push(e.clone());
            }
            if role.as_deref() == Some("AXWindow") {
                window = Some(el);
                break;
            }
            current = parent;
        }
        Ok((chain, window))
    }
}

/// 应用里点下的元素链，及链的真正主人（菜单栏项属于菜单所在的进程）。
fn resolve(cache: &mut Cache, w: &WindowInfo, p: Point, deadline: Instant) -> Result<(Vec<Element>, i32), Slow> {
    if w.is_menu_bar() {
        let Some(item) = ax::menu_item_at(p, w.pid) else { return Ok((Vec::new(), w.pid)) };
        let owner = ax::pid_of(&item).unwrap_or(w.pid);
        return Ok((cache.chain(item)?.0, owner));
    }
    let app = ax::application(w.pid);
    ax::open_web_tree(w.pid);
    let Some(hit) = ax::element_at(&app, p)? else { return Ok((Vec::new(), w.pid)) };
    let (best, area) = cache.search(hit, p, deadline)?;
    let (chain, window) = cache.chain(best)?;
    // 结果仍占窗口四分之一以上：多半命中了遮罩或空容器，从窗口整体再搜一遍，取更小的。
    if area >= w.bounds.area() / 4.0
        && let Some(window) = window
    {
        let (other, other_area) = cache.search(window, p, deadline)?;
        if other_area < area {
            return Ok((cache.chain(other)?.0, w.pid));
        }
    }
    Ok((chain, w.pid))
}

fn window_element(w: &WindowInfo) -> Element {
    Element { role: "AXWindow".into(), label: w.title.clone(), frame: w.bounds, ..Default::default() }
}

/// 命中点要落在最深元素里（容 1pt），否则是应用把点归给了别处。
fn near(f: &Rect, p: Point) -> bool {
    Rect { x: f.x - 1.0, y: f.y - 1.0, w: f.w + 2.0, h: f.h + 2.0 }.contains(p)
}

pub(super) fn hit_test(p: Point) -> Target {
    let deadline = Instant::now() + BUDGET;
    let display = screen::display_at(p);
    let trusted = ax::trusted();
    let inner = Rect { x: display.frame.x + 160.0, y: display.frame.y + 160.0, w: display.frame.w - 320.0, h: display.frame.h - 320.0 };
    let me = screen::own_pid();
    for w in screen::windows_at(p).into_iter().filter(|w| w.pid != me) {
        // Dock 在普通窗口上方铺了一层全屏透明窗：只在屏幕边缘且命中 Dock 图标时才算 Dock。
        let dock = w.is_dock_surface(&display.frame);
        if dock && (!trusted || inner.contains(p)) {
            continue;
        }
        let mut chain = Vec::new();
        let mut owner = w.pid;
        if trusted {
            let mut guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
            let cache = guard.get_or_insert_with(|| Cache { nodes: HashMap::new(), children: HashMap::new(), slow: HashMap::new() });
            cache.trim();
            let paused = cache.slow.get(&w.pid).is_some_and(|t| t.elapsed() < SLOW_PAUSE);
            if !paused {
                match resolve(cache, &w, p, deadline) {
                    Ok((c, pid)) => (chain, owner) = (c, pid),
                    // 应用没在超时内回答：先只给窗口，暂停询问它一会儿。
                    Err(Slow) => {
                        cache.slow.insert(w.pid, Instant::now());
                    }
                }
            }
            if chain.first().is_some_and(|e| !near(&e.frame, p)) {
                chain.clear();
            }
        }
        if dock && !chain.first().is_some_and(|e| matches!(e.role.as_str(), "AXDockItem" | "AXMenuItem")) {
            continue;
        }
        // 别的整屏透明层（通知中心弹横幅时）：辅助功能指到了比整屏小的东西（横幅本身）才算，否则透过去。
        if !dock && w.is_overlay(&display.frame) && !chain.first().is_some_and(|e| e.frame.area() < w.bounds.area() * 0.9) {
            continue;
        }
        // 窗口信息：优先取元素链里的窗口（标题无需屏幕录制授权），否则用窗口列表。
        let window = chain
            .iter()
            .find(|e| e.role == "AXWindow")
            .map(|e| Window { title: e.label.clone(), frame: e.frame })
            .or_else(|| (!w.is_menu_bar()).then(|| Window { title: w.title.clone(), frame: w.bounds }));
        // 通用宿主（nsh-macos-host 等）连包名也说明不了是谁时，用窗口标题当应用名
        let app: App = screen::app_info(owner, if owner == w.pid { w.owner.as_deref() } else { None })
            .named(None, window.as_ref().and_then(|w| w.title.as_deref()));
        if chain.is_empty() {
            if w.is_menu_bar() {
                // 菜单栏的空白处：不属于任何应用，只给出菜单栏这一层。
                let bar = Element { role: "AXMenuBar".into(), frame: w.bounds, ..Default::default() };
                return Target { app: None, window: None, display, chain: vec![bar] };
            }
            chain.push(window_element(&w));
        }
        return Target { app: Some(app), window, display, chain };
    }
    // 点下只有桌面。
    Target { app: None, window: None, display, chain: Vec::new() }
}

// ============================================================================
//  框里有什么：完整落在框内的元素
// ============================================================================

/// 找框里元素的总时长上限与最多看多少个元素。慢应用到点就交出已找到的。
const INSIDE_BUDGET: Duration = Duration::from_millis(150);
const INSIDE_NODES: usize = 3000;
/// 最多列出几个。
const INSIDE_LIMIT: usize = 20;

/// 没有名字也值得列出的角色：用户看得见、能操作的东西。没名字的分组、滚动区等只往下找，不列出。
fn worth(e: &Element) -> bool {
    e.label.is_some()
        || e.value.is_some()
        || matches!(
            e.role.as_str(),
            "AXButton" | "AXTextField" | "AXTextArea" | "AXCheckBox" | "AXImage" | "AXLink" | "AXPopUpButton" | "AXSlider"
        )
}

/// 完整落在 rect 里的界面元素（按层次从外到内，至多 INSIDE_LIMIT 个）。只看框中心下那扇他人窗口；
/// 列出一个元素后不再列它里面的（按钮里的文字不重复）。没有辅助功能授权、应用太慢时返回已找到的（可能为空）。
pub(super) fn elements_in(rect: Rect) -> Vec<Element> {
    if !ax::trusted() {
        return Vec::new();
    }
    let center = rect.center();
    let Some(w) = screen::content_window_at(center) else { return Vec::new() };
    let deadline = Instant::now() + INSIDE_BUDGET;
    let mut guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let cache = guard.get_or_insert_with(|| Cache { nodes: HashMap::new(), children: HashMap::new(), slow: HashMap::new() });
    cache.trim();
    if cache.slow.get(&w.pid).is_some_and(|t| t.elapsed() < SLOW_PAUSE) {
        return Vec::new();
    }
    inside(cache, &w, rect, center, deadline).unwrap_or_else(|Slow| {
        cache.slow.insert(w.pid, Instant::now());
        Vec::new()
    })
}

fn inside(cache: &mut Cache, w: &WindowInfo, rect: Rect, center: Point, deadline: Instant) -> Result<Vec<Element>, Slow> {
    let app = ax::application(w.pid);
    let Some(hit) = ax::element_at(&app, center)? else { return Ok(Vec::new()) };
    let Some(window) = cache.chain(hit)?.1 else { return Ok(Vec::new()) };
    let mut found = Vec::new();
    let mut queue = std::collections::VecDeque::from([window]);
    let mut seen = 0;
    while let Some(el) = queue.pop_front() {
        if found.len() >= INSIDE_LIMIT || seen >= INSIDE_NODES || Instant::now() >= deadline {
            break;
        }
        seen += 1;
        if let Some(e) = cache.node(&el)?.element.clone() {
            if e.frame.intersect(&rect).is_none() {
                continue; // 与框不相交：整棵子树跳过
            }
            if covers(&rect, &e.frame) && worth(&e) {
                found.push(e);
                continue;
            }
        }
        queue.extend(cache.kids(&el)?);
    }
    Ok(found)
}

/// outer 完整包住 inner（容 1pt）。
fn covers(outer: &Rect, inner: &Rect) -> bool {
    inner.x >= outer.x - 1.0
        && inner.y >= outer.y - 1.0
        && inner.x + inner.w <= outer.x + outer.w + 1.0
        && inner.y + inner.h <= outer.y + outer.h + 1.0
}
