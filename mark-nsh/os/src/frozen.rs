// [INPUT]: 依赖 types 的 Rect；平台模块提供的 Still（选中那一刻冻结的一整屏）。
// [OUTPUT]: 提供 hold / take / forget（冻结现场的暂存，按编号），place（全局范围换成图上像素），fit（缩到长边不超过给定值），
//           Image / Canvas（RGBA 图与画布）、Mark 与 draw_marks（细朱红框、点下处的圈、箭头与编号牌）、place_labels（编号牌放哪）、
//           scene_diff 与 SCENE_CHANGED（两张图变了的格子占几成、超过多少算换了画面）、same_scene（旧底图还能不能给这一条用：整幅与框的周围都没大变，框里是选中那一刻的样子）、flat（是不是一片纯色），以及 crop_rgba、shrink_rgba。
// [POS]: mark-os 里截图的跨平台部分。截图在选中那一刻就冻结（此后焦点怎么变都不影响），确认时才切图落盘，放弃就丢。
//        编号牌放在框外左上方，放不下才换边或放进框里，牌与牌不互相压。取屏与编码 PNG 归平台模块，写哪几张图归 shots；
//        这里只管暂存与像素运算，纯 Rust，单测覆盖。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use std::sync::Mutex;

use crate::types::Rect;

/// 朱红：与设计变量 action-mark（#cf4029）一致。
pub const VERMILION: [u8; 3] = [0xcf, 0x40, 0x29];
/// 同时暂存的现场至多几份：每份是一整屏的像素，放弃与确认都会释放；万一漏了，最旧的先丢。
const CAP: usize = 4;

// ============================================================================
//  暂存：选中时 hold，确认时 take（拿走再切图），放弃时 forget
// ============================================================================

struct Store<T> {
    next: u32,
    held: Vec<(u32, T)>,
}

static STORE: Mutex<Store<crate::platform::Still>> = Mutex::new(Store { next: 1, held: Vec::new() });

fn store() -> std::sync::MutexGuard<'static, Store<crate::platform::Still>> {
    STORE.lock().unwrap_or_else(|e| e.into_inner())
}

/// 暂存一份现场，返回它的编号。超过 CAP 份时丢最旧的。
pub fn hold(still: crate::platform::Still) -> u32 {
    let mut s = store();
    let id = s.next;
    s.next = s.next.wrapping_add(1).max(1);
    s.held.push((id, still));
    while s.held.len() > CAP {
        s.held.remove(0);
    }
    id
}

/// 拿走一份现场（之后它不再暂存）。没有这个编号（已丢或过期）返回 None。
pub fn take(id: u32) -> Option<crate::platform::Still> {
    let mut s = store();
    let at = s.held.iter().position(|(i, _)| *i == id)?;
    Some(s.held.remove(at).1)
}

/// 丢掉一份现场。没有也不报错。
pub fn forget(id: u32) {
    let _ = take(id);
}

// ============================================================================
//  范围换算：全局 pt → 冻结图上的像素
// ============================================================================

/// 图上的像素范围（左上角与宽高，整数）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Px {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
}

/// rect（全局 pt）落在冻结图上的像素范围。covered 是冻结图覆盖的全局范围，image 是它的像素尺寸。
/// 超出部分裁掉；完全落在外面返回 None。
pub fn place(rect: &Rect, covered: &Rect, image: (usize, usize)) -> Option<Px> {
    let r = rect.intersect(covered)?;
    let (sx, sy) = (image.0 as f64 / covered.w, image.1 as f64 / covered.h);
    let x0 = ((r.x - covered.x) * sx).floor().max(0.0) as usize;
    let y0 = ((r.y - covered.y) * sy).floor().max(0.0) as usize;
    let x1 = (((r.x + r.w - covered.x) * sx).ceil() as usize).min(image.0);
    let y1 = (((r.y + r.h - covered.y) * sy).ceil() as usize).min(image.1);
    (x1 > x0 && y1 > y0).then_some(Px { x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
}

/// 缩到长边不超过 max（不放大），至少 1 像素。
pub fn fit(w: usize, h: usize, max: usize) -> (usize, usize) {
    let long = w.max(h);
    if long <= max || long == 0 {
        return (w.max(1), h.max(1));
    }
    let k = max as f64 / long as f64;
    (((w as f64 * k).round() as usize).max(1), ((h as f64 * k).round() as usize).max(1))
}

// ============================================================================
//  画框与编号：RGBA（或 RGBX）每像素 4 字节，前三字节为 R、G、B
// ============================================================================

/// 一张可画的图：像素在 px 里，每行 stride 字节。
pub struct Canvas<'a> {
    pub px: &'a mut [u8],
    pub w: usize,
    pub h: usize,
    pub stride: usize,
}

impl Canvas<'_> {
    /// 填一个矩形（半开区间，超出部分裁掉）。
    fn fill(&mut self, x0: i64, y0: i64, x1: i64, y1: i64, rgb: [u8; 3]) {
        let (x0, x1) = (x0.clamp(0, self.w as i64) as usize, x1.clamp(0, self.w as i64) as usize);
        let (y0, y1) = (y0.clamp(0, self.h as i64) as usize, y1.clamp(0, self.h as i64) as usize);
        for y in y0..y1 {
            let row = y * self.stride;
            for x in x0..x1 {
                let i = row + x * 4;
                self.px[i..i + 3].copy_from_slice(&rgb);
            }
        }
    }

    /// 矩形的边（向外画 t 像素，不压住框里的内容）。
    fn frame(&mut self, x0: i64, y0: i64, x1: i64, y1: i64, t: i64, rgb: [u8; 3]) {
        self.fill(x0 - t, y0 - t, x1 + t, y0, rgb);
        self.fill(x0 - t, y1, x1 + t, y1 + t, rgb);
        self.fill(x0 - t, y0, x0, y1, rgb);
        self.fill(x1, y0, x1 + t, y1, rgb);
    }
}

/// 3×5 的点阵，每行三位，高位在左：数字与 a–f（同一条里的几个元素记作 3a、3b…）。
const GLYPHS: [(char, [u8; 5]); 16] = [
    ('0', [0b111, 0b101, 0b101, 0b101, 0b111]),
    ('1', [0b010, 0b110, 0b010, 0b010, 0b111]),
    ('2', [0b111, 0b001, 0b111, 0b100, 0b111]),
    ('3', [0b111, 0b001, 0b111, 0b001, 0b111]),
    ('4', [0b101, 0b101, 0b111, 0b001, 0b001]),
    ('5', [0b111, 0b100, 0b111, 0b001, 0b111]),
    ('6', [0b111, 0b100, 0b111, 0b101, 0b111]),
    ('7', [0b111, 0b001, 0b010, 0b010, 0b010]),
    ('8', [0b111, 0b101, 0b111, 0b101, 0b111]),
    ('9', [0b111, 0b101, 0b111, 0b001, 0b111]),
    ('a', [0b000, 0b011, 0b101, 0b101, 0b011]),
    ('b', [0b100, 0b110, 0b101, 0b101, 0b110]),
    ('c', [0b000, 0b011, 0b100, 0b100, 0b011]),
    ('d', [0b001, 0b011, 0b101, 0b101, 0b011]),
    ('e', [0b000, 0b010, 0b111, 0b100, 0b011]),
    ('f', [0b001, 0b010, 0b111, 0b010, 0b010]),
];
const WHITE: [u8; 3] = [0xff, 0xff, 0xff];

/// 一张 RGBA 图，每行 w*4 字节。
pub struct Image {
    pub w: usize,
    pub h: usize,
    pub px: Vec<u8>,
}

impl Image {
    pub fn canvas(&mut self) -> Canvas<'_> {
        Canvas { px: &mut self.px, w: self.w, h: self.h, stride: self.w * 4 }
    }
    /// 切出 r（须在图内）。
    pub fn cut(&self, r: Px) -> Image {
        Image { w: r.w, h: r.h, px: crop_rgba(&self.px, self.w, r) }
    }
}

/// 图上要标的一处（图上像素）。point：选中整扇窗口时的点下处，画成一个圈；to：「挪到这里」的终点，画箭头。
#[derive(Debug, Clone, PartialEq)]
pub struct Mark {
    pub rect: (f64, f64, f64, f64),
    pub label: String,
    pub point: bool,
    pub to: Option<(f64, f64)>,
}

/// 线宽（像素）：细，不挡内容。外侧再描 1 像素白边，免得和底色混在一起。
const STROKE: i64 = 2;
/// 点阵一格的像素与编号牌的内边距、离框的间隙。
const DOT: i64 = 2;
const PAD: i64 = 3;
const GAP: i64 = 3;
/// 点下处的圈半径。
const RING: i64 = 7;

type Box4 = (i64, i64, i64, i64); // x0, y0, x1, y1（半开）

fn overlap(a: Box4, b: Box4) -> i64 {
    let w = (a.2.min(b.2) - a.0.max(b.0)).max(0);
    let h = (a.3.min(b.3) - a.1.max(b.1)).max(0);
    w * h
}

/// 一处标记在图上的范围：太小的（点、细线）至少 6 像素见方，居中；点下处是圈的外接方块。
fn mark_box(m: &Mark) -> Box4 {
    let (x, y, w, h) = m.rect;
    if m.point {
        let (cx, cy) = ((x + w / 2.0).round() as i64, (y + h / 2.0).round() as i64);
        return (cx - RING, cy - RING, cx + RING + 1, cy + RING + 1);
    }
    let (mut x0, mut y0, mut x1, mut y1) = (x.round() as i64, y.round() as i64, (x + w).round() as i64, (y + h).round() as i64);
    if x1 - x0 < 6 {
        let c = (x0 + x1) / 2;
        (x0, x1) = (c - 3, c + 3);
    }
    if y1 - y0 < 6 {
        let c = (y0 + y1) / 2;
        (y0, y1) = (c - 3, c + 3);
    }
    (x0, y0, x1, y1)
}

/// 编号牌的大小。
fn label_size(label: &str) -> (i64, i64) {
    let n = label.chars().count().max(1) as i64;
    (n * 3 * DOT + (n - 1) * DOT + PAD * 2, 5 * DOT + PAD * 2)
}

/// 给每处找编号牌的位置：先放框外左上方（底边离框 GAP），放不下（出图、压住别的牌）依次试框外左侧、
/// 框外左下方、框外右侧、框外右上方，再横向挪一挪；都不行才放进框里左上角。尽量不压住任何框里的内容。
pub fn place_labels(w: usize, h: usize, marks: &[Mark]) -> Vec<Box4> {
    let (w, h) = (w as i64, h as i64);
    let boxes: Vec<Box4> = marks.iter().map(mark_box).collect();
    let mut placed: Vec<Box4> = Vec::new();
    for (i, m) in marks.iter().enumerate() {
        let (lw, lh) = label_size(&m.label);
        let (x0, y0, x1, y1) = boxes[i];
        let o = STROKE + 1; // 框线外沿
        let spots = [
            (x0 - o, y0 - o - GAP - lh),
            (x0 - o - GAP - lw, y0 - o),
            (x0 - o, y1 + o + GAP),
            (x1 + o + GAP, y0 - o),
            (x1 + o - lw, y0 - o - GAP - lh),
            (x0 + o, y0 + o),
        ];
        let mut best: Option<(i64, Box4)> = None;
        for (k, &(sx, sy)) in spots.iter().enumerate() {
            for (j, dx) in [0, lw / 2 + DOT, -(lw / 2 + DOT), lw + DOT, 2 * (lw + DOT)].into_iter().enumerate() {
                let (lx, ly) = (sx + dx, sy);
                let r = (lx, ly, lx + lw, ly + lh);
                if lx < 0 || ly < 0 || r.2 > w || r.3 > h {
                    continue;
                }
                if placed.iter().any(|p| overlap(*p, r) > 0) {
                    continue;
                }
                // 压住框里的内容要付代价（放进自己框里的最后一个候选除外，它本就是退路）
                let covered: i64 = boxes.iter().map(|b| overlap(*b, r)).sum();
                let cost = covered * 4 + k as i64 * 40 + j as i64 * 25;
                if best.is_none_or(|(c, _)| cost < c) {
                    best = Some((cost, r));
                }
            }
        }
        // 实在没地方（图太小）：贴在框里左上角，夹在图内
        let r = best.map(|(_, r)| r).unwrap_or_else(|| {
            let lx = (x0 + o).clamp(0, (w - lw).max(0));
            let ly = (y0 + o).clamp(0, (h - lh).max(0));
            (lx, ly, lx + lw, ly + lh)
        });
        placed.push(r);
    }
    placed
}

/// 画全部标记：细朱红框（外侧白边）或点下处的圈、「挪到这里」的箭头，最后画编号牌（朱红底白字），牌不互相压。
pub fn draw_marks(c: &mut Canvas, marks: &[Mark]) {
    for m in marks {
        let (x0, y0, x1, y1) = mark_box(m);
        if m.point {
            let (cx, cy) = ((x0 + x1) / 2, (y0 + y1) / 2);
            c.ring(cx, cy, RING + 1, 1, WHITE);
            c.ring(cx, cy, RING, STROKE, VERMILION);
            c.fill(cx - 1, cy - 1, cx + 2, cy + 2, VERMILION);
        } else {
            c.frame(x0 - STROKE, y0 - STROKE, x1 + STROKE, y1 + STROKE, 1, WHITE);
            c.frame(x0, y0, x1, y1, STROKE, VERMILION);
        }
        if let Some((tx, ty)) = m.to {
            let from = (((x0 + x1) / 2) as f64, ((y0 + y1) / 2) as f64);
            c.arrow(from, (tx, ty), STROKE + 1, VERMILION);
        }
    }
    let labels = place_labels(c.w, c.h, marks);
    for (m, r) in marks.iter().zip(labels) {
        c.fill(r.0, r.1, r.2, r.3, VERMILION);
        for (i, ch) in m.label.chars().enumerate() {
            let Some((_, rows)) = GLYPHS.iter().find(|(g, _)| *g == ch) else { continue };
            let dx = r.0 + PAD + i as i64 * 4 * DOT;
            for (row, bits) in rows.iter().enumerate() {
                for col in 0..3 {
                    if bits & (0b100 >> col) != 0 {
                        let (px, py) = (dx + col * DOT, r.1 + PAD + row as i64 * DOT);
                        c.fill(px, py, px + DOT, py + DOT, WHITE);
                    }
                }
            }
        }
    }
}

impl Canvas<'_> {
    /// 圆环：半径 r，向内 t 像素。
    fn ring(&mut self, cx: i64, cy: i64, r: i64, t: i64, rgb: [u8; 3]) {
        for y in cy - r..=cy + r {
            for x in cx - r..=cx + r {
                let d = (((x - cx).pow(2) + (y - cy).pow(2)) as f64).sqrt();
                if d <= r as f64 + 0.5 && d > (r - t) as f64 - 0.5 {
                    self.fill(x, y, x + 1, y + 1, rgb);
                }
            }
        }
    }

    /// 粗线：沿线每半像素点一个 t 见方的点。
    fn line(&mut self, a: (f64, f64), b: (f64, f64), t: i64, rgb: [u8; 3]) {
        let len = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();
        let steps = (len * 2.0).ceil().max(1.0) as i64;
        for i in 0..=steps {
            let k = i as f64 / steps as f64;
            let (x, y) = ((a.0 + (b.0 - a.0) * k).round() as i64, (a.1 + (b.1 - a.1) * k).round() as i64);
            self.fill(x - t / 2, y - t / 2, x - t / 2 + t, y - t / 2 + t, rgb);
        }
    }

    /// 箭头：线 + 终点两侧各一道 25° 的短线。外侧先描白边。
    fn arrow(&mut self, a: (f64, f64), b: (f64, f64), t: i64, rgb: [u8; 3]) {
        let angle = (b.1 - a.1).atan2(b.0 - a.0);
        let head = 12.0;
        let wings = [angle + std::f64::consts::PI - 0.45, angle + std::f64::consts::PI + 0.45];
        for (color, width) in [(WHITE, t + 2), (rgb, t)] {
            self.line(a, b, width, color);
            for w in wings {
                self.line(b, (b.0 + head * w.cos(), b.1 + head * w.sin()), width, color);
            }
        }
    }
}

/// 两张图看起来差多少：都缩到 48×48 格，RGB 平均差超过 CELL_CHANGED 的格子占几成（0–1）。判断同一扇窗口前后两次选中时画面是不是变了。
/// 不用整张的平均差：浅色界面换一页（一页字换成一页图标），缩小后都是浅灰，左边栏又不变，平均差很小（实测 5，同页约 2），
/// 数变了的格子才分得开（实测换页 25%，同页带框也不到 5%）。
pub fn scene_diff(a: &Image, b: &Image) -> f64 {
    const SIDE: usize = 48;
    const CELL_CHANGED: u32 = 12;
    let ta = shrink_rgba(&a.px, a.w, a.h, SIDE, SIDE);
    let tb = shrink_rgba(&b.px, b.w, b.h, SIDE, SIDE);
    let changed = ta
        .chunks(4)
        .zip(tb.chunks(4))
        .filter(|(p, q)| (0..3).map(|k| u32::from(p[k].abs_diff(q[k]))).sum::<u32>() > 3 * CELL_CHANGED)
        .count();
    changed as f64 / (SIDE * SIDE) as f64
}
/// scene_diff 超过它算换了画面（变了的格子占一成以上），另起一张概览。光标闪烁、悬停高亮、一行选中这类小变化在它以下；
/// 滚动、换页、换标签都在它以上（框按屏幕位置画，滚过了旧框就对不上）。
pub const SCENE_CHANGED: f64 = 0.10;
/// 框的周围、整扇窗口变了的格子超过它，旧底图上这一片已不是当时的样子。
pub const NEAR_CHANGED: f64 = 0.15;
/// 框里变了的格子超过它就不沿用旧底图：框住的东西要是这一条选中那一刻的样子（还在出字的对话多出一行也算变了）。
/// 只容得下光标闪一下这种零星的变化。
pub const BOX_CHANGED: f64 = 0.03;

/// before 能不能当 now 这一条的底图：整幅变了的格子不过 SCENE_CHANGED，框里（boxed）不过 BOX_CHANGED，
/// near 里每一块（框的周围、整扇窗口，now 上的像素）不过 NEAR_CHANGED。
/// 只看整幅不够：白板大半是空白，拖开几百 pt 变的格子也不到一成，框就按屏幕位置画到了拖动前的东西上；
/// 对话还在出字时，框里多出的一行在整幅里也不显。框里的画面必须是选中那一刻的，周围管框在空白处时。
/// 尺寸不同的两张不算同一画面（框按比例换算会错位）。返回整幅的差，越小越像。
pub fn same_scene(before: &Image, now: &Image, boxed: Option<Px>, near: &[Px]) -> Option<f64> {
    if (before.w, before.h) != (now.w, now.h) {
        return None;
    }
    let d = scene_diff(before, now);
    if d > SCENE_CHANGED {
        return None;
    }
    let changed = |r: Px| near_diff(&before.cut(r), &now.cut(r));
    if boxed.is_some_and(|r| changed(r) > BOX_CHANGED) {
        return None;
    }
    near.iter().all(|&r| changed(r) <= NEAR_CHANGED).then_some(d)
}

/// 框本身、框的周围差多少：有东西的格子里变了几成（0–1）。都缩到 48×48 格；格子与底色（before 里最多的那种颜色）
/// RGB 差之和超过 3×INKED 算有东西，前后差之和超过 3×INKED 算变了；分母是前后任一张有东西的格子，至少五十分之一的格子（零星的光标不至于算成大变）。
/// 按有东西的格子算：白板大半是空白，便签挪走那一块在整块里只占几成，在有东西的格子里几乎全变了。
/// INKED 比悬停高亮（浅灰底，约 23）大：高亮一行不算变了；字、便签、图标挪了才算。
pub fn near_diff(a: &Image, b: &Image) -> f64 {
    const SIDE: usize = 48;
    const INKED: u32 = 30;
    let ta = shrink_rgba(&a.px, a.w, a.h, SIDE, SIDE);
    let tb = shrink_rgba(&b.px, b.w, b.h, SIDE, SIDE);
    let mut counts = std::collections::HashMap::new();
    for p in ta.chunks(4) {
        *counts.entry((p[0] >> 4, p[1] >> 4, p[2] >> 4)).or_insert(0u32) += 1;
    }
    let bg = ta.chunks(4).max_by_key(|p| counts[&(p[0] >> 4, p[1] >> 4, p[2] >> 4)]).map(|p| [p[0], p[1], p[2]]).unwrap_or([255; 3]);
    let far = |p: &[u8], q: &[u8]| (0..3).map(|k| u32::from(p[k].abs_diff(q[k]))).sum::<u32>() > 3 * INKED;
    let (mut inked, mut changed) = (0usize, 0usize);
    for (p, q) in ta.chunks(4).zip(tb.chunks(4)) {
        if far(p, &bg) || far(q, &bg) {
            inked += 1;
        }
        if far(p, q) {
            changed += 1;
        }
    }
    changed as f64 / inked.max(SIDE * SIDE / 50) as f64
}

/// 一片纯色：每个通道的标准差都不到 FLAT（0–255）。框在工具栏空位、空白处时切出来就是这样，单看它认不出在哪。
const FLAT: f64 = 2.0;
pub fn flat(image: &Image) -> bool {
    let n = (image.w * image.h).max(1) as f64;
    (0..3).all(|k| {
        let (mut sum, mut sq) = (0.0, 0.0);
        for p in image.px.chunks(4) {
            let v = f64::from(p[k]);
            sum += v;
            sq += v * v;
        }
        let mean = sum / n;
        (sq / n - mean * mean).max(0.0).sqrt() < FLAT
    })
}

// ============================================================================
//  纯像素的切图与缩小：Windows 的截图是内存里的像素，用这两个；macOS 交给 CoreGraphics
// ============================================================================

/// 从 w 宽的 RGBA 图里切出 r。
pub fn crop_rgba(src: &[u8], w: usize, r: Px) -> Vec<u8> {
    let mut out = Vec::with_capacity(r.w * r.h * 4);
    for y in r.y..r.y + r.h {
        let row = (y * w + r.x) * 4;
        out.extend_from_slice(&src[row..row + r.w * 4]);
    }
    out
}

/// 盒式缩小：每个输出像素取它覆盖的源像素的平均。只缩不放。
pub fn shrink_rgba(src: &[u8], w: usize, h: usize, ow: usize, oh: usize) -> Vec<u8> {
    let mut out = vec![0u8; ow * oh * 4];
    for oy in 0..oh {
        let (y0, y1) = (oy * h / oh, ((oy + 1) * h / oh).max(oy * h / oh + 1).min(h));
        for ox in 0..ow {
            let (x0, x1) = (ox * w / ow, ((ox + 1) * w / ow).max(ox * w / ow + 1).min(w));
            let mut sum = [0u32; 4];
            for y in y0..y1 {
                for x in x0..x1 {
                    let i = (y * w + x) * 4;
                    for (k, s) in sum.iter_mut().enumerate() {
                        *s += u32::from(src[i + k]);
                    }
                }
            }
            let count = ((y1 - y0) * (x1 - x0)) as u32;
            let o = (oy * ow + ox) * 4;
            for k in 0..4 {
                out[o + k] = (sum[k] / count) as u8;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canvas(w: usize, h: usize) -> Vec<u8> {
        vec![0x40; w * h * 4]
    }
    fn at(px: &[u8], w: usize, x: usize, y: usize) -> [u8; 3] {
        let i = (y * w + x) * 4;
        [px[i], px[i + 1], px[i + 2]]
    }

    #[test]
    fn place_maps_points_to_pixels_and_clips() {
        let covered = Rect { x: 0.0, y: 0.0, w: 100.0, h: 50.0 };
        // 2 倍屏：10pt → 20px
        let p = place(&Rect { x: 10.0, y: 5.0, w: 20.0, h: 10.0 }, &covered, (200, 100)).unwrap();
        assert_eq!(p, Px { x: 20, y: 10, w: 40, h: 20 });
        // 超出右下角的部分裁掉
        let p = place(&Rect { x: 90.0, y: 40.0, w: 50.0, h: 50.0 }, &covered, (200, 100)).unwrap();
        assert_eq!(p, Px { x: 180, y: 80, w: 20, h: 20 });
        assert!(place(&Rect { x: 200.0, y: 0.0, w: 5.0, h: 5.0 }, &covered, (200, 100)).is_none());
    }

    #[test]
    fn fit_shrinks_long_edge_only() {
        assert_eq!(fit(3456, 2234, 1568), (1568, 1014));
        assert_eq!(fit(800, 2000, 1568), (627, 1568));
        assert_eq!(fit(900, 600, 1568), (900, 600));
    }

    fn image(w: usize, h: usize) -> Image {
        Image { w, h, px: canvas(w, h) }
    }
    fn mark(rect: (f64, f64, f64, f64), label: &str) -> Mark {
        Mark { rect, label: label.into(), point: false, to: None }
    }
    fn inside(r: Box4, b: Box4) -> bool {
        r.0 >= b.0 && r.1 >= b.1 && r.2 <= b.2 && r.3 <= b.3
    }

    #[test]
    fn label_sits_outside_above_left_and_box_content_is_untouched() {
        let mut img = image(400, 300);
        let m = mark((100.0, 120.0, 150.0, 80.0), "12");
        let r = place_labels(400, 300, std::slice::from_ref(&m))[0];
        // 框外左上方：牌的底边在框线外沿之上，左边与框线外沿对齐
        assert!(r.3 < 120 - STROKE && r.0 == 100 - STROKE - 1, "牌应在框外左上方：{r:?}");
        draw_marks(&mut img.canvas(), &[m]);
        let w = img.w;
        // 框里的内容一点不压；紧贴框外是细朱红线，再外一圈白边
        for (x, y) in [(175, 160), (100, 120), (249, 199)] {
            assert_eq!(at(&img.px, w, x, y), [0x40; 3]);
        }
        assert_eq!(at(&img.px, w, 99, 160), VERMILION);
        assert_eq!(at(&img.px, w, 98, 160), VERMILION);
        assert_eq!(at(&img.px, w, 97, 160), WHITE);
        assert_eq!(at(&img.px, w, 96, 160), [0x40; 3]);
        let label: Vec<[u8; 3]> = (r.0..r.2).flat_map(|x| (r.1..r.3).map(move |y| (x, y))).map(|(x, y)| at(&img.px, w, x as usize, y as usize)).collect();
        assert!(label.contains(&VERMILION) && label.contains(&WHITE), "编号牌应有朱红底与白字");
    }

    #[test]
    fn label_flips_when_clipped_and_never_leaves_the_image() {
        // 贴顶的框：上方放不下，换到左侧或下方，不进框里
        let m = mark((40.0, 0.0, 100.0, 30.0), "3");
        let r = place_labels(300, 200, std::slice::from_ref(&m))[0];
        assert!(r.1 >= 0 && overlap(r, mark_box(&m)) == 0, "贴顶时牌应换到框外别处：{r:?}");
        // 占满整张图的框：只能放进框里，夹在图内
        let full = mark((0.0, 0.0, 120.0, 80.0), "345");
        let r = place_labels(120, 80, std::slice::from_ref(&full))[0];
        assert!(inside(r, (0, 0, 120, 80)), "牌要在图内：{r:?}");
    }

    #[test]
    fn labels_never_overlap_each_other() {
        // 九个挨得很近的框（像一排按钮），牌一个都不互相压
        let marks: Vec<Mark> = (0..9).map(|i| mark((40.0 + i as f64 * 36.0, 100.0, 30.0, 24.0), &(i + 1).to_string())).collect();
        let r = place_labels(500, 300, &marks);
        for i in 0..r.len() {
            assert!(inside(r[i], (0, 0, 500, 300)));
            for j in i + 1..r.len() {
                assert_eq!(overlap(r[i], r[j]), 0, "牌 {} 与 {} 压在一起", i + 1, j + 1);
            }
        }
    }

    #[test]
    fn point_is_a_ring_and_arrow_reaches_its_end() {
        let mut img = image(200, 120);
        let point = Mark { rect: (60.0, 60.0, 1.0, 1.0), label: "1".into(), point: true, to: None };
        let arrow = Mark { rect: (10.0, 10.0, 20.0, 20.0), label: "2".into(), point: false, to: Some((150.0, 90.0)) };
        draw_marks(&mut img.canvas(), &[point, arrow]);
        let w = img.w;
        assert_eq!(at(&img.px, w, 60, 60), VERMILION); // 圈心一点
        assert_eq!(at(&img.px, w, 60 + RING as usize, 60), VERMILION); // 圈上
        assert_eq!(at(&img.px, w, 60 + 4, 60), [0x40; 3]); // 圈里空着
        assert_eq!(at(&img.px, w, 150, 90), VERMILION); // 箭头画到终点
    }

    #[test]
    fn scene_diff_tells_same_from_changed() {
        let a = image(100, 60);
        let mut b = image(100, 60);
        assert_eq!(scene_diff(&a, &b), 0.0);
        b.canvas().fill(0, 0, 100, 30, WHITE);
        assert!(scene_diff(&a, &b) > SCENE_CHANGED);
    }

    // 浅色界面：左边栏不变，右边一页字换成一页图标。两页缩小后都是浅灰，整张平均差很小，仍要算换了画面
    fn light_page(icons: bool) -> Image {
        let (w, h) = (1180, 780);
        let mut img = image(w, h);
        let mut c = img.canvas();
        c.fill(240, 0, w as i64, h as i64, WHITE);
        if icons {
            for row in 0..4 {
                for col in 0..7 {
                    let (x, y) = (300 + col * 110, 250 + row * 140);
                    c.fill(x, y, x + 60, y + 6, [0x30; 3]);
                    c.fill(x, y + 40, x + 60, y + 46, [0x30; 3]);
                    c.fill(x + 10, y + 70, x + 50, y + 76, [0x60; 3]);
                }
            }
        } else {
            for row in 0..11 {
                let y = 250 + row * 41;
                c.fill(300, y, 1000, y + 4, [0x30; 3]);
                c.fill(300, y + 18, 1100, y + 21, [0x90; 3]);
            }
        }
        img
    }

    /// 列表页悬停高亮第二行：浅灰底铺在字下面，字还在。
    fn hover_row(shade: u8) -> Image {
        let mut img = light_page(false);
        let mut c = img.canvas();
        c.fill(280, 285, 1140, 326, [shade; 3]);
        c.fill(300, 291, 1000, 295, [0x30; 3]);
        c.fill(300, 309, 1100, 312, [0x90; 3]);
        img
    }

    #[test]
    fn a_light_page_swapped_for_another_is_a_new_scene_but_a_hovered_row_is_not() {
        let list = light_page(false);
        let grid = light_page(true);
        assert!(scene_diff(&list, &grid) > SCENE_CHANGED, "换了一页：{}", scene_diff(&list, &grid));
        let mut hovered = light_page(false);
        hovered.canvas().fill(280, 290, 1140, 328, [0xe8; 3]); // 悬停高亮一行
        assert!(scene_diff(&list, &hovered) <= SCENE_CHANGED, "只高亮一行：{}", scene_diff(&list, &hovered));
    }

    /// 一块空白居多的白板：几张便签（黄底、几行字），整块平移 (dx, dy)、按 zoom 缩放（以左上角为准）。
    fn board(notes: usize, dx: i64, dy: i64, zoom: f64) -> Image {
        let (w, h) = (1440, 900);
        let mut img = image(w, h);
        let mut c = img.canvas();
        c.fill(0, 0, w as i64, h as i64, WHITE);
        let spots = [(100, 120), (760, 200), (220, 520), (1100, 140), (600, 560), (980, 520), (1250, 650), (80, 720), (700, 340), (400, 300)];
        let z = |v: i64| (v as f64 * zoom) as i64;
        for &(x, y) in spots.iter().take(notes) {
            let (x, y) = (z(x) + dx, z(y) + dy);
            c.fill(x, y, x + z(140), y + z(110), [0xff, 0xe0, 0x80]);
            for l in 0..4 {
                c.fill(x + z(12), y + z(18 + l * 22), x + z(120), y + z(24 + l * 22), [0x30; 3]);
            }
        }
        img
    }
    /// 框（图上像素）周围至少 400×300 的一块，与 shots 的 locate 同一取法。
    fn near(x: usize, y: usize, w: usize, h: usize) -> [Px; 2] {
        let (nw, nh) = (w.max(400), h.max(300));
        let nx = (x + w / 2).saturating_sub(nw / 2).min(1440 - nw);
        let ny = (y + h / 2).saturating_sub(nh / 2).min(900 - nh);
        [Px { x, y, w, h }, Px { x: nx, y: ny, w: nw, h: nh }]
    }

    #[test]
    fn a_sparse_whiteboard_dragged_or_zoomed_is_a_new_scene_for_the_box() {
        let before = board(3, 0, 0, 1.0);
        let on_note = near(100, 120, 140, 110);
        let blank = near(480, 380, 120, 80); // 两张便签之间的空白
        for (dx, dy) in [(10, 0), (40, 0), (0, 40), (150, 0), (300, 100), (-200, -60)] {
            let now = board(3, dx, dy, 1.0);
            assert!(scene_diff(&before, &now) <= SCENE_CHANGED, "空白多，单看整幅分不出：{dx},{dy}");
            assert_eq!(same_scene(&before, &now, Some(on_note[0]), &on_note[1..]), None, "框在便签上，拖动 {dx},{dy}");
            assert_eq!(same_scene(&before, &now, Some(blank[0]), &blank[1..]), None, "框在便签之间的空白，拖动 {dx},{dy}");
        }
        for zoom in [0.8, 0.9, 1.25] {
            let now = board(3, 0, 0, zoom);
            assert_eq!(same_scene(&before, &now, Some(on_note[0]), &on_note[1..]), None, "框在便签上，缩放 {zoom}");
            assert_eq!(same_scene(&before, &now, Some(blank[0]), &blank[1..]), None, "框在空白，缩放 {zoom}");
        }
        assert!(same_scene(&before, &board(3, 0, 0, 1.0), Some(on_note[0]), &on_note[1..]).is_some(), "没动");
        let mut cursor = board(3, 0, 0, 1.0);
        cursor.canvas().fill(232, 206, 234, 224, [0x30; 3]); // 便签里多了一个光标
        assert!(same_scene(&before, &cursor, Some(on_note[0]), &on_note[1..]).is_some(), "光标闪一下不算换画面");
    }

    /// 一页对话：几段字，出字中的那段 lines 行。
    fn chat(lines: i64) -> Image {
        let (w, h) = (1180, 780);
        let mut img = image(w, h);
        let mut c = img.canvas();
        c.fill(0, 0, w as i64, h as i64, WHITE);
        for k in 0..6 {
            c.fill(200, 60 + k * 26, 1000, 66 + k * 26, [0x30; 3]);
        }
        for k in 0..lines {
            c.fill(200, 260 + k * 26, 1000, 266 + k * 26, [0x30; 3]);
        }
        img
    }

    #[test]
    fn a_chat_still_writing_inside_the_box_is_a_new_scene_but_one_above_it_is_not() {
        let before = chat(10);
        let now = chat(11); // 打字的工夫，对话又出了一行
        assert!(scene_diff(&before, &now) <= SCENE_CHANGED, "整幅里一行不显");
        let whole = Px { x: 0, y: 0, w: 1180, h: 780 };
        let answer = Px { x: 180, y: 240, w: 840, h: 400 }; // 框住正在出字的那段
        assert_eq!(same_scene(&before, &now, Some(answer), &[whole]), None, "框里多了一行");
        let question = Px { x: 180, y: 50, w: 840, h: 170 }; // 框住上面已经写完的那段
        assert!(same_scene(&before, &now, Some(question), &[whole]).is_some(), "框里没变");
    }

    #[test]
    fn a_hovered_row_inside_the_box_keeps_the_scene() {
        let list = light_page(false);
        let row = [Px { x: 300, y: 290, w: 700, h: 38 }, Px { x: 280, y: 160, w: 860, h: 300 }, Px { x: 0, y: 0, w: 1180, h: 780 }];
        assert!(same_scene(&list, &hover_row(0xe8), Some(row[0]), &row[1..]).is_some(), "框住的那行悬停变浅灰");
        let mut wider = image(1180, 790);
        wider.canvas().fill(0, 0, 1180, 790, WHITE);
        assert_eq!(same_scene(&list, &wider, None, &[]), None, "尺寸不同");
    }

    #[test]
    fn flat_tells_blank_from_content() {
        let mut a = image(40, 20);
        assert!(flat(&a));
        a.canvas().fill(5, 5, 15, 9, WHITE);
        assert!(!flat(&a));
    }

    #[test]
    fn crop_and_shrink_keep_colors() {
        let (w, h) = (4, 4);
        let mut px = canvas(w, h);
        for p in px.chunks_mut(4).take(2) {
            p[..3].copy_from_slice(&VERMILION);
        }
        let c = crop_rgba(&px, w, Px { x: 0, y: 0, w: 2, h: 1 });
        assert_eq!(&c[..3], &VERMILION);
        let s = shrink_rgba(&px, w, h, 2, 2);
        assert_eq!(s.len(), 16);
        assert_eq!(s[4..7], [0x40; 3]);
    }
}
