// [INPUT]: 依赖 capture 的整屏截图与 PNG 写出，frozen 的像素换算与 Image，CoreGraphics 的裁切与位图上下文，ImageIO 读 PNG。
// [OUTPUT]: 提供 Still（冻结的一整屏，可跨线程暂存）、freeze（选中那一刻截下点所在的整块屏）、window（找回一扇窗口并单独截它）、covered / pixels（它覆盖的全局范围与像素尺寸）、
//           region（切出一块并缩到给定像素，得到 RGBA）、write_png / read_png（RGBA 与 PNG 互转）。
// [POS]: 在 mac 中实现「选中即冻结、确认才落盘」的取像素部分。画框、比对与写哪几张图在 crate 的 shots 模块里，跨平台。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use std::path::Path;

use objc2_core_foundation::{CFRetained, CFURL, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGBitmapContextCreateImage, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo, CGInterpolationQuality,
};
use objc2_image_io::CGImageSource;

use super::capture;
use crate::frozen::{self, Image, Px};
use crate::types::{Point, Rect};
use crate::{Error, Result};

/// 冻结的一整屏：原分辨率的图与它覆盖的全局范围。
pub struct Still {
    image: CFRetained<CGImage>,
    covered: Rect,
}

// CGImage 创建后不可变，CoreGraphics 允许跨线程读取；暂存区只在锁内转交。
unsafe impl Send for Still {}

/// 截下点 at 所在的整块屏。默认不含 Mark 自己的窗口；include_self 时留下把手与面板（批注 Mark 本身）。
pub fn freeze(at: Point, include_self: bool) -> Result<Still> {
    let (image, covered) = capture::whole(at, include_self)?;
    Ok(Still { image, covered })
}

/// 按包名与标题找回一扇窗口并单独截下（拍改后图）。没找到返回 None。covered 为窗口现在的全局范围。
pub fn window(bundle: &str, title: &str) -> Result<Option<Still>> {
    Ok(capture::window(bundle, title)?.map(|(image, covered)| Still { image, covered }))
}

pub fn covered(still: &Still) -> Rect {
    still.covered
}

pub fn pixels(still: &Still) -> (usize, usize) {
    (CGImage::width(Some(&still.image)), CGImage::height(Some(&still.image)))
}

fn cg_rect(px: Px) -> CGRect {
    CGRect { origin: CGPoint { x: px.x as f64, y: px.y as f64 }, size: CGSize { width: px.w as f64, height: px.h as f64 } }
}

/// 把一张 CGImage 画进 w×h 的 RGBA 缓冲（高质量插值，缩放随之完成）。
fn draw(image: &CGImage, w: usize, h: usize) -> Result<Image> {
    let mut px = vec![0u8; w * h * 4];
    let space = CGColorSpace::new_device_rgb();
    let ctx = unsafe {
        CGBitmapContextCreate(px.as_mut_ptr().cast(), w, h, 8, w * 4, space.as_deref(), CGImageAlphaInfo::NoneSkipLast.0)
    }
    .ok_or_else(|| Error::new("无法创建位图"))?;
    CGContext::set_interpolation_quality(Some(&ctx), CGInterpolationQuality::High);
    CGContext::draw_image(Some(&ctx), CGRect { origin: CGPoint { x: 0.0, y: 0.0 }, size: CGSize { width: w as f64, height: h as f64 } }, Some(image));
    drop(ctx);
    // 位图的第 0 行是图的最上一行
    Ok(Image { w, h, px })
}

/// 冻结整屏里 area（全局 pt）那块，缩到 w×h 像素。area 超出这块屏的部分裁掉；全在屏外报错。
pub fn region(still: &Still, area: Rect, w: usize, h: usize) -> Result<Image> {
    let px = frozen::place(&area, &still.covered, pixels(still)).ok_or_else(|| Error::new("截图范围不在这块屏上"))?;
    let part = CGImage::with_image_in_rect(Some(&still.image), cg_rect(px)).ok_or_else(|| Error::new("裁切截图失败"))?;
    draw(&part, w.max(1), h.max(1))
}

/// RGBA 写成 PNG（先写临时文件再改名）。
pub fn write_png(image: &Image, dest: &Path) -> Result<()> {
    let mut px = image.px.clone();
    let space = CGColorSpace::new_device_rgb();
    let ctx = unsafe {
        CGBitmapContextCreate(px.as_mut_ptr().cast(), image.w, image.h, 8, image.w * 4, space.as_deref(), CGImageAlphaInfo::NoneSkipLast.0)
    }
    .ok_or_else(|| Error::new("无法创建位图"))?;
    let cg = CGBitmapContextCreateImage(Some(&ctx)).ok_or_else(|| Error::new("无法生成图片"))?;
    capture::write_png(&cg, dest)
}

/// 读 PNG 成 RGBA（原尺寸）。
pub fn read_png(path: &Path) -> Result<Image> {
    let url = CFURL::from_file_path(path).ok_or_else(|| Error::new(format!("路径无效：{}", path.display())))?;
    let source = unsafe { CGImageSource::with_url(&url, None) }.ok_or_else(|| Error::new(format!("读不了图片：{}", path.display())))?;
    let image = unsafe { source.image_at_index(0, None) }.ok_or_else(|| Error::new(format!("读不了图片：{}", path.display())))?;
    draw(&image, CGImage::width(Some(&image)), CGImage::height(Some(&image)))
}
