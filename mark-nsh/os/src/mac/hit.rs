// [INPUT]: 依赖 ax 的单元素读取、窗口列表与命中，screen 的窗口、显示器与应用查询。
// [OUTPUT]: 提供 hit_test：点下最深元素到窗口的整条链，以及它的应用、窗口与显示器；
//           elements_in：完整落在框里的元素（至多 20 个，限时 150ms）。
// [POS]: 在 mac 中承担悬停路径。每次移动指针都会调用，所以带缓存、仅限未缓存 IPC 的搜索预算、
//        滚动区裁剪和慢应用熔断；保证 NSH / WebView 等高活跃窗口不因单次 IPC 抖动退回整窗。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 为什么按应用问、不问系统级元素：先用 CG 窗口列表找到点下最前的他人窗口，再问那个应用自己的元素树。
// Mark 自己的窗口（全屏拾取层、把手、面板）一律跳过：Mark 的界面由界面层用自己的组件树解析，
// 拾取层盖满整屏，不跳过就永远只能命中它；向本进程发 AX 询问还可能等主线程而卡住。
//
// 丝滑与稳定的四条保证：
//   1. 元素信息按元素缓存 NODE_TTL：在同一片界面里移动，命中缓存直接走内存（不计入 IPC 预算）。
//   2. SEARCH_BUDGET 从 element_at 返回后才开始计时，只限制新增的跨进程 IPC；预算用完时仍可走
//      STALE_TTL 内的旧缓存继续往下找，再由 chain 对最深元素重读核对，避免偶发卡顿退回整扇 AXWindow。
//   3. 滚动区（AXScrollArea）裁剪：搜索和返回的链都按可见滚动区裁剪，滚出视野的子元素不会误中，
//      长文档（如 WKWebView 的 AXWebArea）不会给出几千 pt 的离屏外框。
//   4. 应用超时（kAXErrorCannotComplete）即记为慢，SLOW_PAUSE 内只给窗口一层，不再询问它。

use std::collections::HashMap;
use std::hash::Hash;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::ax::{self, Ax, Fetched, Key, Slow};
use super::screen::{self, WindowInfo};
use crate::types::{App, Element, Point, Rect, Target, Window};

/// 深度搜索里新增跨进程 IPC 的总时间预算（从 element_at 返回后起算，不影响已缓存节点）。
const SEARCH_BUDGET: Duration = Duration::from_millis(20);
/// 缓存新鲜期：期内直接读内存，不发 IPC。
const NODE_TTL: Duration = Duration::from_millis(3000);
/// 缓存兜底期：IPC 预算耗尽时，期内旧缓存仍可用于导向搜索，最终由 chain 重读最深元素核对。
const STALE_TTL: Duration = Duration::from_secs(30);
const SLOW_PAUSE: Duration = Duration::from_secs(2);
/// 链最多几层（最深元素往上）。
const MAX_CHAIN: usize = 40;
/// 往下搜时最深几层、每个元素最多看几个子元素、单次搜索最多展开几个节点。
const SEARCH_DEPTH: usize = 48;
const CHILD_LIMIT: usize = 200;
const WINDOW_LIMIT: usize = 32;
const MAX_SEARCH_NODES: usize = 1024;
/// 缓存超过这么多元素就整体清空，防止无限长大。
const CACHE_LIMIT: usize = 20_000;

struct NodeData<K> {
    element: Option<Element>,
    role: Option<String>,
    parent: Option<K>,
}

trait AxSource {
    type Id: Clone + Eq + Hash;
    fn fetch(&mut self, id: &Self::Id) -> Result<NodeData<Self::Id>, Slow>;
    fn children(&mut self, id: &Self::Id) -> Result<Vec<Self::Id>, Slow>;
    fn now(&self) -> Instant {
        Instant::now()
    }
}

struct LiveAx;

impl AxSource for LiveAx {
    type Id = Key;

    fn fetch(&mut self, id: &Key) -> Result<NodeData<Key>, Slow> {
        let Fetched { element, role, parent } = ax::fetch(&id.0)?;
        Ok(NodeData { element, role, parent: parent.map(Key) })
    }

    fn children(&mut self, id: &Key) -> Result<Vec<Key>, Slow> {
        Ok(ax::children(&id.0, CHILD_LIMIT)?.into_iter().map(Key).collect())
    }
}

struct Node<K> {
    element: Option<Element>,
    role: Option<String>,
    parent: Option<K>,
    at: Instant,
}

struct TreeCache<K> {
    nodes: HashMap<K, Node<K>>,
    children: HashMap<K, (Vec<K>, Instant)>,
}

struct Cache {
    tree: TreeCache<Key>,
    slow: HashMap<i32, Instant>,
}

// AXUIElement 是 CF 对象，AX 客户端 API 可在任意线程调用；缓存只在锁内使用。
unsafe impl Send for Cache {}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

impl<K: Clone + Eq + Hash> TreeCache<K> {
    fn new() -> Self {
        Self { nodes: HashMap::new(), children: HashMap::new() }
    }

    fn clear(&mut self) {
        self.nodes.clear();
        self.children.clear();
    }

    /// 局部失效某个容器的子列表及其直接子节点缓存（如滚动或列表重挂载导致旧句柄失效），
    /// 保留外层 AXWindow 等仍有效的缓存，避免重试时重扫整扇窗口。
    fn invalidate_children(&mut self, parent: &K) {
        if let Some((old_kids, _)) = self.children.remove(parent) {
            for k in old_kids {
                self.nodes.remove(&k);
            }
        }
    }

    fn trim(&mut self) {
        if self.nodes.len() + self.children.len() > CACHE_LIMIT {
            self.clear();
        }
    }

    /// 读取节点：新鲜缓存直接命中，否则发 IPC 刷新（用于 chain 回溯与框内元素）。
    fn node<S: AxSource<Id = K>>(&mut self, src: &mut S, id: &K) -> Result<&Node<K>, Slow> {
        let now = src.now();
        let fresh = self.nodes.get(id).is_some_and(|n| now.saturating_duration_since(n.at) < NODE_TTL);
        if !fresh {
            let data = src.fetch(id)?;
            self.nodes.insert(id.clone(), Node { element: data.element, role: data.role, parent: data.parent, at: src.now() });
        }
        Ok(&self.nodes[id])
    }

    /// 预算内读取节点：新鲜缓存无条件命中；过新鲜期但仍在预算内则刷新；超预算时回落到 STALE_TTL 内的旧缓存。
    fn node_budgeted<S: AxSource<Id = K>>(&mut self, src: &mut S, id: &K, deadline: Instant) -> Result<Option<&Node<K>>, Slow> {
        let now = src.now();
        if self.nodes.get(id).is_some_and(|n| now.saturating_duration_since(n.at) < NODE_TTL) {
            return Ok(self.nodes.get(id));
        }
        if now < deadline {
            let data = src.fetch(id)?;
            self.nodes.insert(id.clone(), Node { element: data.element, role: data.role, parent: data.parent, at: src.now() });
            return Ok(self.nodes.get(id));
        }
        if self.nodes.get(id).is_some_and(|n| now.saturating_duration_since(n.at) < STALE_TTL) {
            return Ok(self.nodes.get(id));
        }
        Ok(None)
    }

    fn kids<S: AxSource<Id = K>>(&mut self, src: &mut S, id: &K) -> Result<Vec<K>, Slow> {
        let now = src.now();
        if let Some((kids, at)) = self.children.get(id)
            && now.saturating_duration_since(*at) < NODE_TTL
        {
            return Ok(kids.clone());
        }
        let kids = src.children(id)?;
        self.children.insert(id.clone(), (kids.clone(), src.now()));
        Ok(kids)
    }

    fn kids_budgeted<S: AxSource<Id = K>>(&mut self, src: &mut S, id: &K, deadline: Instant) -> Result<Option<Vec<K>>, Slow> {
        let now = src.now();
        if let Some((kids, at)) = self.children.get(id)
            && now.saturating_duration_since(*at) < NODE_TTL
        {
            return Ok(Some(kids.clone()));
        }
        if now < deadline {
            let kids = src.children(id)?;
            self.children.insert(id.clone(), (kids.clone(), src.now()));
            return Ok(Some(kids));
        }
        if let Some((kids, at)) = self.children.get(id)
            && now.saturating_duration_since(*at) < STALE_TTL
        {
            return Ok(Some(kids.clone()));
        }
        Ok(None)
    }

    /// 从 start 起深度优先，只进可见裁剪后包含该点的子元素，找可见面积最小的（同面积取更深的）。
    /// 返回 `(最优节点, 可见面积, 搜索树里的父节点)`。
    /// 应用的命中常停在容器上（NSH 窗口常停在 AXWindow），或命中透明遮罩，真正的内容在子节点或兄弟里。
    /// 缓存命中永不受 deadline 阻断；只有新增 IPC 受 deadline 限制。
    fn search<S: AxSource<Id = K>>(
        &mut self,
        src: &mut S,
        start: K,
        p: Point,
        clip_root: Rect,
        deadline: Instant,
    ) -> Result<(K, f64, Option<K>), Slow> {
        let (start_vis, start_scroll) = match self.node_budgeted(src, &start, deadline)? {
            Some(n) => (
                n.element.as_ref().and_then(|e| e.frame.intersect(&clip_root)).filter(|f| f.contains(p)),
                n.role.as_deref() == Some("AXScrollArea"),
            ),
            None => (None, false),
        };
        let start_area = start_vis.map(|f| f.area()).unwrap_or(f64::INFINITY);
        let start_clip = if start_scroll { start_vis.unwrap_or(clip_root) } else { clip_root };
        let mut best: (f64, usize, K, Option<K>) = (start_area, 0usize, start.clone(), None);
        let mut stack = vec![(start, 0usize, start_clip)];
        let mut visited = 0usize;
        while let Some((el, depth, clip)) = stack.pop() {
            if visited >= MAX_SEARCH_NODES || depth >= SEARCH_DEPTH {
                continue;
            }
            visited += 1;
            let Some(kids) = self.kids_budgeted(src, &el, deadline)? else { continue };
            let mut inside = Vec::new();
            for child in kids {
                let Some(node) = self.node_budgeted(src, &child, deadline)? else { continue };
                let Some(vis) = node.element.as_ref().and_then(|e| e.frame.intersect(&clip)).filter(|f| f.contains(p)) else {
                    continue;
                };
                let child_clip = if node.role.as_deref() == Some("AXScrollArea") { vis } else { clip };
                inside.push((vis.area(), child, child_clip));
            }
            // 小的先搜：压栈时倒序，可见面积最小的最先弹出。
            inside.sort_by(|a, b| b.0.total_cmp(&a.0));
            for (area, child, child_clip) in inside {
                if area < best.0 || (area == best.0 && depth + 1 > best.1) {
                    best = (area, depth + 1, child.clone(), Some(el.clone()));
                }
                stack.push((child, depth + 1, child_clip));
            }
        }
        Ok((best.2, best.0, best.3))
    }

    /// 从 hit 出发搜索并回溯链，若命中的缓存句柄已失效（列表重挂载）或已滚离指针，
    /// 先局部失效其父容器的子列表再重试，仍无效时整体清缓存重试一次，避免闪出一帧 AXWindow。
    fn resolve_from<S: AxSource<Id = K>>(
        &mut self,
        src: &mut S,
        hit: K,
        p: Point,
        bounds: Rect,
        budget: Duration,
    ) -> Result<Vec<Element>, Slow> {
        let had_cache = !self.nodes.is_empty() || !self.children.is_empty();
        let (mut chain, mut parent) = self.resolve_once(src, hit.clone(), p, bounds, budget)?;
        let valid = |c: &[Element]| c.first().is_some_and(|e| near(&e.frame, p));
        if valid(&chain) || !had_cache {
            return Ok(if valid(&chain) { chain } else { Vec::new() });
        }
        // 优先局部失效父容器的子列表：保留 AXWindow 等上层热缓存。
        if let Some(p_node) = parent.take() {
            self.invalidate_children(&p_node);
            let (retry, _) = self.resolve_once(src, hit.clone(), p, bounds, budget)?;
            if valid(&retry) {
                return Ok(retry);
            }
        }
        // 父容器本身也可能已重挂载或滚动：清空整棵树缓存后再试一次。
        self.clear();
        (chain, _) = self.resolve_once(src, hit, p, bounds, budget)?;
        Ok(if valid(&chain) { chain } else { Vec::new() })
    }

    fn resolve_once<S: AxSource<Id = K>>(
        &mut self,
        src: &mut S,
        hit: K,
        p: Point,
        bounds: Rect,
        budget: Duration,
    ) -> Result<(Vec<Element>, Option<K>), Slow> {
        let deadline = src.now() + budget;
        let (best, area, parent) = self.search(src, hit.clone(), p, bounds, deadline)?;
        let (mut chain, window) = self.chain(src, best)?;
        // 结果仍占窗口四分之一以上且起点不是整扇窗口：多半命中了遮罩或空容器，从窗口整体再搜一遍，取可见面积更小的。
        if area >= bounds.area() / 4.0
            && let Some(window) = window
            && window != hit
        {
            let (other, other_area, other_parent) = self.search(src, window, p, bounds, deadline)?;
            if other_area < area {
                let (mut other_chain, _) = self.chain(src, other)?;
                clip_chain(&mut other_chain, bounds, p);
                return Ok((other_chain, other_parent));
            }
        }
        clip_chain(&mut chain, bounds, p);
        Ok((chain, parent))
    }

    /// 从 deepest 往上到窗口（含）。到应用节点就停（菜单栏里的元素没有窗口）。
    /// 最深元素总是重读一次，保证高亮框跟得上滚动。
    fn chain<S: AxSource<Id = K>>(&mut self, src: &mut S, deepest: K) -> Result<(Vec<Element>, Option<K>), Slow> {
        self.nodes.remove(&deepest);
        let mut chain: Vec<Element> = Vec::new();
        let mut window = None;
        let mut current = Some(deepest);
        while let Some(el) = current {
            if chain.len() >= MAX_CHAIN {
                break;
            }
            let node = self.node(src, &el)?;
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

/// 命中点要落在元素里（容 1pt），否则是应用把点归给了别处。
fn near(f: &Rect, p: Point) -> bool {
    Rect { x: f.x - 1.0, y: f.y - 1.0, w: f.w + 2.0, h: f.h + 2.0 }.contains(p)
}

/// 按窗口与外层滚动区（AXScrollArea）裁剪链上每个元素的外框，去掉滚出视野的离屏部分。
fn clip_chain(chain: &mut [Element], window_bounds: Rect, p: Point) {
    if !near(&window_bounds, p) {
        return;
    }
    let mut clip = window_bounds;
    for e in chain.iter_mut().rev() {
        if e.role != "AXWindow"
            && let Some(vis) = e.frame.intersect(&clip)
            && near(&vis, p)
        {
            e.frame = vis;
        }
        if e.role == "AXScrollArea" && near(&e.frame, p) {
            clip = e.frame;
        }
    }
}

/// element_at 没命中（如 WKWebView 返回 kAXErrorNotImplemented）时，从应用窗口列表找到覆盖该点且最贴合 w.bounds 的 AXWindow。
fn matching_window(
    cache: &mut TreeCache<Key>,
    src: &mut LiveAx,
    app: &Ax,
    bounds: Rect,
    p: Point,
    deadline: Instant,
) -> Result<Option<Key>, Slow> {
    let wins = ax::windows(app, WINDOW_LIMIT)?;
    let mut best: Option<(f64, Key)> = None;
    for win in wins {
        let key = Key(win);
        let Some(f) = cache.node_budgeted(src, &key, deadline)?.and_then(|n| n.element.as_ref()).map(|e| e.frame) else {
            continue;
        };
        if !f.contains(p) {
            continue;
        }
        let diff = (f.x - bounds.x).abs() + (f.y - bounds.y).abs() + (f.w - bounds.w).abs() + (f.h - bounds.h).abs();
        if best.as_ref().is_none_or(|(d, _)| diff < *d) {
            best = Some((diff, key));
        }
    }
    Ok(best.map(|(_, k)| k))
}

/// 应用里点下的元素链，及链的真正主人（菜单栏项属于菜单所在的进程）。
fn resolve(cache: &mut TreeCache<Key>, w: &WindowInfo, p: Point) -> Result<(Vec<Element>, i32), Slow> {
    let mut src = LiveAx;
    if w.is_menu_bar() {
        let Some(item) = ax::menu_item_at(p, w.pid) else { return Ok((Vec::new(), w.pid)) };
        let owner = ax::pid_of(&item).unwrap_or(w.pid);
        return Ok((cache.chain(&mut src, Key(item))?.0, owner));
    }
    let app = ax::application(w.pid);
    ax::open_web_tree(w.pid);
    let hit = match ax::element_at(&app, p)? {
        Some(el) => Key(el),
        None => {
            let deadline = Instant::now() + SEARCH_BUDGET;
            match matching_window(cache, &mut src, &app, w.bounds, p, deadline)? {
                Some(win) => win,
                None => return Ok((Vec::new(), w.pid)),
            }
        }
    };
    // 搜索预算从 element_at 返回后起算：目标应用主线程忙时，element_at 的耗时不会吃光搜索预算。
    let chain = cache.resolve_from(&mut src, hit, p, w.bounds, SEARCH_BUDGET)?;
    Ok((chain, w.pid))
}

fn window_element(w: &WindowInfo) -> Element {
    Element { role: "AXWindow".into(), label: w.title.clone(), frame: w.bounds, ..Default::default() }
}

pub(super) fn hit_test(p: Point) -> Target {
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
            let cache = guard.get_or_insert_with(|| Cache { tree: TreeCache::new(), slow: HashMap::new() });
            cache.tree.trim();
            let paused = cache.slow.get(&w.pid).is_some_and(|t| t.elapsed() < SLOW_PAUSE);
            if !paused {
                match resolve(&mut cache.tree, &w, p) {
                    Ok((c, pid)) => (chain, owner) = (c, pid),
                    // 应用没在超时内回答：先只给窗口，暂停询问它一会儿。
                    Err(Slow) => {
                        cache.slow.insert(w.pid, Instant::now());
                    }
                }
                if chain.first().is_some_and(|e| !near(&e.frame, p)) {
                    chain.clear();
                }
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
    let cache = guard.get_or_insert_with(|| Cache { tree: TreeCache::new(), slow: HashMap::new() });
    cache.tree.trim();
    if cache.slow.get(&w.pid).is_some_and(|t| t.elapsed() < SLOW_PAUSE) {
        return Vec::new();
    }
    inside(&mut cache.tree, &w, rect, center, deadline).unwrap_or_else(|Slow| {
        cache.slow.insert(w.pid, Instant::now());
        Vec::new()
    })
}

fn inside(cache: &mut TreeCache<Key>, w: &WindowInfo, rect: Rect, center: Point, deadline: Instant) -> Result<Vec<Element>, Slow> {
    let mut src = LiveAx;
    let app = ax::application(w.pid);
    let Some(hit) = ax::element_at(&app, center)? else { return Ok(Vec::new()) };
    let Some(window) = cache.chain(&mut src, Key(hit))?.1 else { return Ok(Vec::new()) };
    let mut found = Vec::new();
    let mut queue = std::collections::VecDeque::from([window]);
    let mut seen = 0;
    while let Some(el) = queue.pop_front() {
        if found.len() >= INSIDE_LIMIT || seen >= INSIDE_NODES || Instant::now() >= deadline {
            break;
        }
        seen += 1;
        if let Some(e) = cache.node(&mut src, &el)?.element.clone() {
            if e.frame.intersect(&rect).is_none() {
                continue; // 与框不相交：整棵子树跳过
            }
            if covers(&rect, &e.frame) && worth(&e) {
                found.push(e);
                continue;
            }
        }
        queue.extend(cache.kids(&mut src, &el)?);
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

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeNode {
        role: &'static str,
        label: Option<&'static str>,
        frame: Rect,
        parent: Option<usize>,
        children: Vec<usize>,
    }

    struct FakeAx {
        nodes: HashMap<usize, FakeNode>,
        clock: Instant,
        ipc_cost: Duration,
        fetches: usize,
        kids_calls: usize,
    }

    impl FakeAx {
        fn new(clock: Instant, ipc_cost: Duration) -> Self {
            Self { nodes: HashMap::new(), clock, ipc_cost, fetches: 0, kids_calls: 0 }
        }

        fn add(
            &mut self,
            id: usize,
            role: &'static str,
            label: Option<&'static str>,
            frame: Rect,
            parent: Option<usize>,
            children: Vec<usize>,
        ) {
            self.nodes.insert(id, FakeNode { role, label, frame, parent, children });
        }
    }

    impl AxSource for FakeAx {
        type Id = usize;

        fn fetch(&mut self, id: &usize) -> Result<NodeData<usize>, Slow> {
            self.fetches += 1;
            self.clock += self.ipc_cost;
            let Some(n) = self.nodes.get(id) else {
                // 模拟已卸载的旧 AXUIElement（kAXErrorInvalidUIElement）：fetch 返回空节点
                return Ok(NodeData { element: None, role: None, parent: None });
            };
            Ok(NodeData {
                element: Some(Element { role: n.role.into(), label: n.label.map(str::to_owned), frame: n.frame, ..Default::default() }),
                role: Some(n.role.into()),
                parent: n.parent,
            })
        }

        fn children(&mut self, id: &usize) -> Result<Vec<usize>, Slow> {
            self.kids_calls += 1;
            self.clock += self.ipc_cost;
            Ok(self.nodes.get(id).map(|n| n.children.clone()).unwrap_or_default())
        }

        fn now(&self) -> Instant {
            self.clock
        }
    }

    fn r(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }

    #[test]
    fn cached_search_never_drops_to_window_even_when_deadline_already_elapsed() {
        // 模拟 NSH 窗口（Looper）：AXWindow 下有 40 个子项，其中一个滚动区里有目标按钮
        let t0 = Instant::now();
        let mut ax = FakeAx::new(t0, Duration::from_millis(1));
        let win = r(0.0, 33.0, 1728.0, 1007.0);
        let scroll = r(0.0, 85.0, 400.0, 662.0);
        let btn = r(36.0, 217.0, 356.0, 42.0);
        let mut win_kids = Vec::new();
        for i in 10..48 {
            ax.add(i, "AXButton", None, r(500.0, 100.0 + (i as f64) * 20.0, 80.0, 18.0), Some(0), vec![]);
            win_kids.push(i);
        }
        win_kids.push(1);
        ax.add(0, "AXWindow", Some("Looper"), win, None, win_kids);
        ax.add(1, "AXScrollArea", None, scroll, Some(0), vec![2]);
        ax.add(2, "AXButton", Some("目标项"), btn, Some(1), vec![]);

        let mut cache = TreeCache::new();
        let p = Point { x: 200.0, y: 235.0 };
        // 首次冷搜索给足预算，预热缓存
        let first_deadline = ax.now() + Duration::from_millis(100);
        let (best, _, _) = cache.search(&mut ax, 0, p, win, first_deadline).unwrap();
        assert_eq!(best, 2);

        // 即使 deadline 已经过去（模拟 element_at 花了 12ms），命中缓存仍完整下钻到按钮，零 IPC
        let fetches_before = ax.fetches;
        let kids_before = ax.kids_calls;
        let expired_deadline = ax.now();
        let (best_hot, _, _) = cache.search(&mut ax, 0, p, win, expired_deadline).unwrap();
        assert_eq!(best_hot, 2);
        assert_eq!(ax.fetches, fetches_before);
        assert_eq!(ax.kids_calls, kids_before);

        // NODE_TTL 过期后若 IPC 预算已耗尽，仍可走 STALE_TTL 内的旧缓存下钻到按钮而非退回 AXWindow
        ax.clock += NODE_TTL + Duration::from_millis(500);
        let stale_deadline = ax.now();
        let (best_stale, _, _) = cache.search(&mut ax, 0, p, win, stale_deadline).unwrap();
        assert_eq!(best_stale, 2);
    }

    #[test]
    fn scroll_area_clips_offscreen_children_and_tall_web_containers() {
        let t0 = Instant::now();
        let mut ax = FakeAx::new(t0, Duration::from_millis(0));
        let win = r(0.0, 33.0, 1728.0, 1007.0);
        let scroll = r(1086.0, 164.0, 636.0, 870.0);
        let web_area = r(1086.0, -3011.0, 636.0, 4764.0);
        let group = r(1118.0, -2800.0, 572.0, 4204.0);
        let offscreen_row = r(1118.0, 1050.0, 572.0, 40.0); // 滚出滚动区底部（164+870=1034）
        let text = r(1118.0, 411.0, 569.0, 76.0);
        ax.add(0, "AXWindow", Some("Looper"), win, None, vec![1]);
        ax.add(1, "AXScrollArea", None, scroll, Some(0), vec![2]);
        ax.add(2, "AXWebArea", None, web_area, Some(1), vec![3]);
        ax.add(3, "AXGroup", None, group, Some(2), vec![4, 5]);
        ax.add(4, "AXButton", Some("滚出视野"), offscreen_row, Some(3), vec![]);
        ax.add(5, "AXStaticText", Some("正文"), text, Some(3), vec![]);

        let mut cache = TreeCache::new();
        let p = Point { x: 1350.0, y: 450.0 };
        let deadline = ax.now() + Duration::from_millis(20);
        let (best, _, _) = cache.search(&mut ax, 0, p, win, deadline).unwrap();
        assert_eq!(best, 5);

        // 停在长文档容器空白处：裁剪后的 AXGroup（572×870）面积小于 AXScrollArea（636×870），胜出且外框被裁剪到可见区
        let p_gap = Point { x: 1350.0, y: 600.0 };
        let (best_gap, _, _) = cache.search(&mut ax, 0, p_gap, win, deadline).unwrap();
        assert_eq!(best_gap, 3);
        let (mut chain, _) = cache.chain(&mut ax, best_gap).unwrap();
        clip_chain(&mut chain, win, p_gap);
        assert_eq!(chain[0].frame, r(1118.0, 164.0, 572.0, 870.0));
        assert_eq!(chain[1].frame, scroll);

        // 滚出滚动区底部的子元素不会被命中
        let p_below = Point { x: 1350.0, y: 1036.0 };
        let (best_below, _, _) = cache.search(&mut ax, 0, p_below, win, deadline).unwrap();
        assert_eq!(best_below, 0);
    }

    #[test]
    fn remounted_or_scrolled_cached_child_recovers_without_falling_back_to_window() {
        // 模拟 Looper 右侧栏 review-list-scroll 在缓存期内重挂载列表项（旧句柄失效）与滚动位移
        let t0 = Instant::now();
        let mut ax = FakeAx::new(t0, Duration::from_millis(0));
        let win = r(0.0, 33.0, 1728.0, 1007.0);
        let scroll = r(1086.0, 173.0, 636.0, 861.0);
        let btn_rect = r(1100.0, 246.0, 608.0, 44.0);
        ax.add(0, "AXWindow", Some("Looper"), win, None, vec![10, 1]);
        ax.add(10, "AXButton", Some("旁支按钮"), r(10.0, 50.0, 60.0, 24.0), Some(0), vec![]);
        ax.add(1, "AXScrollArea", None, scroll, Some(0), vec![2]);
        ax.add(2, "AXButton", Some("旧卡片"), btn_rect, Some(1), vec![]);

        let mut cache = TreeCache::new();
        let p = Point { x: 1500.0, y: 255.0 };
        let chain = cache.resolve_from(&mut ax, 0, p, win, SEARCH_BUDGET).unwrap();
        assert_eq!(chain[0].label.as_deref(), Some("旧卡片"));

        // 1) 列表重挂载：旧句柄 2 失效，滚动区 1 换成新句柄 3（同一位置）
        ax.nodes.remove(&2);
        ax.add(3, "AXButton", Some("新卡片"), btn_rect, Some(1), vec![]);
        ax.nodes.get_mut(&1).unwrap().children = vec![3];

        let fetches_before = ax.fetches;
        let chain = cache.resolve_from(&mut ax, 0, p, win, SEARCH_BUDGET).unwrap();
        assert_eq!(chain[0].label.as_deref(), Some("新卡片"));
        assert_eq!(chain.len(), 3); // AXButton → AXScrollArea → AXWindow，未闪退回整窗
        // 局部失效仅刷新了滚动区 1，旁支按钮 10 仍在缓存中未被重读
        assert!(cache.nodes.contains_key(&10));
        assert!(ax.fetches - fetches_before <= 4);

        // 2) 列表滚动：句柄 3 滚走，句柄 4 滚到指针处
        ax.nodes.get_mut(&3).unwrap().frame = r(1100.0, 100.0, 608.0, 44.0);
        ax.add(4, "AXButton", Some("滚入的卡片"), btn_rect, Some(1), vec![]);
        ax.nodes.get_mut(&1).unwrap().children = vec![3, 4];

        let chain = cache.resolve_from(&mut ax, 0, p, win, SEARCH_BUDGET).unwrap();
        assert_eq!(chain[0].label.as_deref(), Some("滚入的卡片"));
        assert_eq!(chain.len(), 3);
    }
}
