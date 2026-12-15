// [INPUT]: 依赖 frozen 的暂存、像素换算、画框与比对，平台模块的 covered / pixels / region / write_png / read_png，types 的 Keep、Kept、Overview。
// [OUTPUT]: 提供 keep（确认时从冻结的整屏写出这一条要留的图：窗口底图、必要时自己的全貌图、小范围的局部图）、
//           render（用窗口底图加各条的框画概览图 overview-<k>.png）、reshoot（改完后找回那扇窗口拍改后图 NNN-after.png）、
//           moved（改前那一块跟着窗口挪到现在的位置）。
// [POS]: mark-os 里交给 Agent 的图怎么出。原则是省 Agent 的看图开销：同一扇窗口的多条批注画在一张概览图上（1× 逻辑点，
//        长边 ≤ 1568），细节图只给小范围，自己的全貌图只在窗口变了或框挤在一起时给。取像素归平台模块，这里跨平台。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use std::path::Path;

use crate::frozen::{self, Image, Mark};
use crate::platform;
use crate::types::{Kept, Keep, Overview, OverviewMark, Rect, Reshoot, Shot, Size};
use crate::{Error, Result};

/// 概览图与全貌图的长边上限（像素，按 1× 逻辑点出图）。Claude 看图的上限是长边 1568，再大会被缩。
pub const OVERVIEW_EDGE: usize = 1568;
/// 局部细节图的长边上限（像素，原分辨率，超出就缩）。
pub const CROP_EDGE: usize = 1024;
/// 同一扇窗口两次选中，缩略图平均差超过它算窗口变了（0–255）。光标闪烁、悬停高亮这类小变化在它以下。
const SCENE_CHANGED: f64 = 10.0;

fn shot(path: &Path, image: &Image) -> Shot {
    Shot { path: path.to_string_lossy().into_owned(), pixels: Size { w: image.w as f64, h: image.h as f64 } }
}

/// 全局 pt 的范围换到 area 出成 w×h 的图上。
fn to_image(r: &Rect, area: &Rect, w: usize, h: usize) -> (f64, f64, f64, f64) {
    let (kx, ky) = (w as f64 / area.w, h as f64 / area.h);
    ((r.x - area.x) * kx, (r.y - area.y) * ky, r.w * kx, r.h * ky)
}

/// 各条（全局 pt）换成 area 出成 w×h 的图上要画的框、圈、箭头与编号牌。
fn to_marks(marks: &[OverviewMark], area: &Rect, w: usize, h: usize) -> Vec<Mark> {
    marks
        .iter()
        .map(|m| {
            let to = m.to.map(|p| {
                let (x, y, _, _) = to_image(&Rect { x: p.x, y: p.y, w: 0.0, h: 0.0 }, area, w, h);
                (x, y)
            });
            Mark { rect: to_image(&m.rect, area, w, h), label: m.label.clone(), point: m.point, to }
        })
        .collect()
}

/// 1× 逻辑点大小、长边不超过 OVERVIEW_EDGE 的像素尺寸。
fn overview_size(area: &Rect) -> (usize, usize) {
    frozen::fit(area.w.round().max(1.0) as usize, area.h.round().max(1.0) as usize, OVERVIEW_EDGE)
}

/// 确认时写图。底图：没有就写下（new），有就比一比（same / differs）。自己的全貌图（画上这一条的 marks）：窗口变了、没给底图或 force_context 时写。
/// 局部图：给了 crop_dest 才写，原分辨率、长边 ≤ CROP_EDGE。返回写下的图（全貌在前）与画面和底图的关系。
pub fn keep(still: platform::Still, spec: &Keep) -> Result<Kept> {
    let covered = platform::covered(&still);
    let area = spec.context.intersect(&covered).unwrap_or(covered);
    let (w, h) = overview_size(&area);
    let window = platform::region(&still, area, w, h)?;
    let scene = match spec.base_dest.as_deref().map(Path::new) {
        None => "none",
        Some(base) if base.is_file() => {
            let before = platform::read_png(base)?;
            if frozen::scene_diff(&before, &window) > SCENE_CHANGED { "differs" } else { "same" }
        }
        Some(base) => {
            platform::write_png(&window, base)?;
            "new"
        }
    };
    let mut shots = Vec::new();
    if let Some(dest) = spec.context_dest.as_deref().map(Path::new)
        && (spec.force_context || matches!(scene, "differs" | "none"))
    {
        let mut context = Image { w: window.w, h: window.h, px: window.px.clone() };
        frozen::draw_marks(&mut context.canvas(), &to_marks(&spec.marks, &area, w, h));
        platform::write_png(&context, dest)?;
        shots.push(shot(dest, &context));
    }
    if let Some(dest) = spec.crop_dest.as_deref().map(Path::new)
        && let Some(crop) = spec.crop.intersect(&covered)
    {
        let px = frozen::place(&crop, &covered, platform::pixels(&still)).ok_or_else(|| Error::new("局部范围为空"))?;
        let (cw, ch) = frozen::fit(px.w, px.h, CROP_EDGE);
        let image = platform::region(&still, crop, cw, ch)?;
        platform::write_png(&image, dest)?;
        shots.push(shot(dest, &image));
    }
    Ok(Kept { shots, scene: scene.into() })
}

/// 概览图：读窗口底图，按各条的范围画细朱红框（点下处画圈、挪动画箭头）与编号牌，写到 dest。
pub fn render(spec: &Overview) -> Result<Shot> {
    let mut image = platform::read_png(Path::new(&spec.base))?;
    let (w, h) = (image.w, image.h);
    frozen::draw_marks(&mut image.canvas(), &to_marks(&spec.marks, &spec.covered, w, h));
    let dest = Path::new(&spec.dest);
    platform::write_png(&image, dest)?;
    Ok(shot(dest, &image))
}

/// 改前那一块（全局 pt，标注时）跟着窗口挪到现在的位置：相对窗口左上角不变，超出现在窗口的部分裁掉；全在外面为 None。
pub fn moved(area: &Rect, was: &Rect, now: &Rect) -> Option<Rect> {
    Rect { x: area.x - was.x + now.x, y: area.y - was.y + now.y, w: area.w, h: area.h }.intersect(now)
}

/// 改后图的像素：与改前图一样的像素密度（px / pt），整块都在窗口里时与改前图一样大，并排看一一对得上。
fn after_size(before_area: &Rect, area: &Rect, before_w: usize, before_h: usize) -> (usize, usize) {
    let (kx, ky) = (before_w as f64 / before_area.w.max(1.0), before_h as f64 / before_area.h.max(1.0));
    (((area.w * kx).round() as usize).max(1), ((area.h * ky).round() as usize).max(1))
}

/// 拍改后图：按包名与标题找回标注时那扇窗口，单独截它（别的窗口挡着也截得到窗口本身），
/// 切出改前图那一块（跟着窗口挪过的位置），按改前图的像素密度写到 dest。没找到窗口返回 None。
pub fn reshoot(spec: &Reshoot) -> Result<Option<Shot>> {
    let Some(still) = platform::window(&spec.bundle, &spec.title)? else { return Ok(None) };
    let now = platform::covered(&still);
    let area = moved(&spec.area, &spec.was, &now).ok_or_else(|| Error::new("改前那一块已不在窗口里（窗口变小了）"))?;
    let before = platform::read_png(Path::new(&spec.before))?;
    let (w, h) = after_size(&spec.area, &area, before.w, before.h);
    let image = platform::region(&still, area, w, h)?;
    let dest = Path::new(&spec.dest);
    platform::write_png(&image, dest)?;
    Ok(Some(shot(dest, &image)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn r(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }

    #[test]
    fn the_before_area_follows_the_window_and_is_clipped_to_it() {
        // 窗口挪了 (100, 50)：那一块跟着挪，大小不变
        assert_eq!(moved(&r(120.0, 140.0, 80.0, 30.0), &r(100.0, 100.0, 400.0, 300.0), &r(200.0, 150.0, 400.0, 300.0)), Some(r(220.0, 190.0, 80.0, 30.0)));
        // 窗口变窄：超出的部分裁掉
        assert_eq!(moved(&r(450.0, 100.0, 100.0, 40.0), &r(100.0, 100.0, 500.0, 300.0), &r(100.0, 100.0, 400.0, 300.0)), Some(r(450.0, 100.0, 50.0, 40.0)));
        // 窗口小到那一块全在外面
        assert_eq!(moved(&r(450.0, 100.0, 50.0, 40.0), &r(100.0, 100.0, 500.0, 300.0), &r(100.0, 100.0, 200.0, 200.0)), None);
    }

    #[test]
    fn the_after_shot_keeps_the_before_pixel_density() {
        // 改前 80×30 pt 出成 160×60 px（2×）：整块都在时一样大，裁掉一半时宽减半
        assert_eq!(after_size(&r(0.0, 0.0, 80.0, 30.0), &r(0.0, 0.0, 80.0, 30.0), 160, 60), (160, 60));
        assert_eq!(after_size(&r(0.0, 0.0, 80.0, 30.0), &r(0.0, 0.0, 40.0, 30.0), 160, 60), (80, 60));
        // 概览图是 1× 逻辑点
        assert_eq!(after_size(&r(0.0, 0.0, 800.0, 600.0), &r(0.0, 0.0, 800.0, 600.0), 800, 600), (800, 600));
    }
}
