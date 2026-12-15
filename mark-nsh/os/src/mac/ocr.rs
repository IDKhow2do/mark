// [INPUT]: 依赖 Vision 的 VNRecognizeTextRequest，CoreGraphics 的位图上下文（给小图留白边）。
// [OUTPUT]: 提供 recognize：识别一张图里的文字，按行给出文字和它在全局坐标里的位置；layout 另给每行逐字的横向分界。
// [POS]: 在 mac 中做本机 OCR。只在内存里处理，不写文件、不联网。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use objc2::AllocAnyThread;
use objc2_core_foundation::{CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGBitmapContextCreateImage, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo, CGInterpolationQuality,
};
use objc2_foundation::{NSArray, NSDictionary, NSRange, NSString};
use objc2_vision::{VNImageRequestHandler, VNRecognizeTextRequest, VNRecognizedText, VNRequest, VNRequestTextRecognitionLevel};

use crate::types::{Line, Rect, TextRead, TextSource};
use crate::{Error, Result};

/// 小图四周留的白边（像素）。单行框选常紧贴字形，识别器需要余量。
const MARGIN: usize = 24;

/// 给矮图留白并放大：高于 128 像素原样返回；矮于 52 像素放大 2 倍。返回（新图，放大倍数，边距）。
fn padded(image: &CGImage) -> (CFRetained<CGImage>, f64, f64) {
    let (w, h) = (CGImage::width(Some(image)), CGImage::height(Some(image)));
    let same = || (unsafe { CFRetained::retain(std::ptr::NonNull::from(image)) }, 1.0, 0.0);
    if h >= 128 {
        return same();
    }
    let zoom = if h < 52 { 2 } else { 1 };
    let (cw, ch) = (w * zoom + MARGIN * 2, h * zoom + MARGIN * 2);
    let space = CGColorSpace::new_device_rgb();
    let Some(ctx) =
        (unsafe { CGBitmapContextCreate(std::ptr::null_mut(), cw, ch, 8, 0, space.as_deref(), CGImageAlphaInfo::NoneSkipLast.0) })
    else {
        return same();
    };
    CGContext::set_rgb_fill_color(Some(&ctx), 1.0, 1.0, 1.0, 1.0);
    CGContext::fill_rect(Some(&ctx), CGRect { origin: CGPoint { x: 0.0, y: 0.0 }, size: CGSize { width: cw as f64, height: ch as f64 } });
    CGContext::set_interpolation_quality(Some(&ctx), CGInterpolationQuality::High);
    let place = CGRect {
        origin: CGPoint { x: MARGIN as f64, y: MARGIN as f64 },
        size: CGSize { width: (w * zoom) as f64, height: (h * zoom) as f64 },
    };
    CGContext::draw_image(Some(&ctx), place, Some(image));
    match CGBitmapContextCreateImage(Some(&ctx)) {
        Some(img) => (img, zoom as f64, MARGIN as f64),
        None => same(),
    }
}

/// 识别 image 里的文字。covered 是这张图在全局坐标里的范围，用来换算每行的位置。
pub(super) fn recognize(image: &CGImage, covered: Rect) -> Result<TextRead> {
    read(image, covered, false)
}

/// 同 recognize，另给每行逐字的横向分界 cuts（「框文字」按字选）。
pub(super) fn layout(image: &CGImage, covered: Rect) -> Result<TextRead> {
    read(image, covered, true)
}

/// 逐字分界：问 Vision 每个字（UTF-16 单位）的框。Vision 的子范围框只求够界面用，
/// 拿不到、比整行还宽或往回走的字记为不确定，按两边确定的分界均分。结果单调不减、落在行内。
fn cuts_of(best: &VNRecognizedText, lead: usize, units: usize, line: (f64, f64), to_x: impl Fn(f64) -> f64) -> Vec<f64> {
    let (left, right) = line;
    let mut known: Vec<Option<f64>> = vec![None; units + 1];
    known[0] = Some(left);
    known[units] = Some(right);
    for i in 0..units {
        let Ok(b) = (unsafe { best.boundingBoxForRange_error(NSRange::new(lead + i, 1)) }) else { continue };
        let bb = unsafe { b.boundingBox() };
        let (x0, x1) = (to_x(bb.origin.x), to_x(bb.origin.x + bb.size.width));
        if units > 2 && x1 - x0 >= (right - left) * 0.9 {
            continue; // 整行的框：这一字没分出来
        }
        if i > 0 && known[i].is_none() {
            known[i] = Some(x0.clamp(left, right));
        }
        if i + 1 < units {
            known[i + 1] = Some(x1.clamp(left, right));
        }
    }
    // 去掉往回走的分界，再把空缺按两边均分
    let mut last = left;
    for k in known.iter_mut() {
        if let Some(x) = *k {
            if x < last {
                *k = None;
            } else {
                last = x;
            }
        }
    }
    let mut cuts = vec![0.0; units + 1];
    let mut i = 0;
    while i <= units {
        if let Some(x) = known[i] {
            cuts[i] = x;
            i += 1;
            continue;
        }
        let a = i - 1;
        let b = (i..=units).find(|&j| known[j].is_some()).unwrap_or(units);
        let (xa, xb) = (cuts[a], known[b].unwrap_or(right));
        for (j, cut) in cuts.iter_mut().enumerate().take(b).skip(i) {
            *cut = xa + (xb - xa) * (j - a) as f64 / (b - a) as f64;
        }
        i = b;
    }
    cuts
}

fn read(image: &CGImage, covered: Rect, with_cuts: bool) -> Result<TextRead> {
    let (input, zoom, margin) = padded(image);
    let (iw, ih) = (CGImage::width(Some(&input)) as f64, CGImage::height(Some(&input)) as f64);
    let request = unsafe { VNRecognizeTextRequest::init(VNRecognizeTextRequest::alloc()) };
    request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
    let languages: Vec<_> = ["zh-Hans", "zh-Hant", "en-US"].iter().map(|l| NSString::from_str(l)).collect();
    request.setRecognitionLanguages(&NSArray::from_retained_slice(&languages));
    request.setUsesLanguageCorrection(false);
    request.setMinimumTextHeight(0.005);
    let handler = unsafe { VNImageRequestHandler::initWithCGImage_options(VNImageRequestHandler::alloc(), &input, &NSDictionary::new()) };
    let as_request: &VNRequest = &request;
    handler
        .performRequests_error(&NSArray::from_slice(&[as_request]))
        .map_err(|e| Error::new(format!("文字识别失败：{}", e.localizedDescription())))?;
    // 局部图像素 → 全局 pt。
    let (src_w, src_h) = (CGImage::width(Some(image)) as f64, CGImage::height(Some(image)) as f64);
    let (kx, ky) = (covered.w / src_w.max(1.0), covered.h / src_h.max(1.0));
    let mut lines = Vec::new();
    for observation in request.results().iter().flat_map(|r| r.iter()) {
        let Some(best) = observation.topCandidates(1).firstObject() else { continue };
        let raw = best.string().to_string();
        let text = raw.trim().to_owned();
        let lead = raw[..raw.len() - raw.trim_start().len()].encode_utf16().count(); // 去掉的行首空白（UTF-16 单位）
        if text.is_empty() {
            continue;
        }
        // Vision 的框是归一化坐标，原点在左下。
        let bb = unsafe { observation.boundingBox() };
        let left = (bb.origin.x * iw - margin) / zoom;
        let top = ((1.0 - bb.origin.y - bb.size.height) * ih - margin) / zoom;
        let frame = Rect {
            x: covered.x + left * kx,
            y: covered.y + top * ky,
            w: bb.size.width * iw / zoom * kx,
            h: bb.size.height * ih / zoom * ky,
        };
        let cuts = with_cuts.then(|| {
            let units = text.encode_utf16().count();
            let to_x = |nx: f64| covered.x + (nx * iw - margin) / zoom * kx;
            cuts_of(&best, lead, units, (frame.x, frame.x + frame.w), to_x)
        });
        lines.push(Line { text, frame, cuts });
    }
    let text = lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("\n");
    Ok(TextRead { text, source: TextSource::Ocr, lines })
}
