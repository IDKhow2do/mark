// [INPUT]: 依赖 platform 的冻结整屏（freeze / covered / pixels / region / write_png），types 的 Point、Rect、Shot、Size、Snap。
// [OUTPUT]: 提供 prepare（截图的暂存目录：进程里第一次用时清掉上次运行留下的整屏与钉图）、snap（截下指针所在的整块屏，
//           写原图与打码底图）、write_png（界面画好的 PNG 字节原子落盘，给出像素尺寸）、png_size（读 PNG 头里的宽高）。
// [POS]: mark-os 里「截图与钉图」的跨平台部分。标注画在界面层（NSH 的 Canvas），导出也在界面层画成 PNG 字节，这里只管取像素与落盘。
//        剪贴板与另存为窗口在平台模块里（mac 的 clipboard::copy_png、save_as）。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use crate::platform;
use crate::types::{Point, Shot, Size, Snap};
use crate::{Error, Result};

/// 打码底图缩到整屏的几分之一：界面把它放大画回去，就是一块一块的马赛克。
pub const BLUR: usize = 14;

static SWEPT: AtomicBool = AtomicBool::new(false);
static SEQ: AtomicU32 = AtomicU32::new(0);

/// 截图的暂存目录：没有就建。进程里第一次用时清掉上次运行留下的整屏与钉图（钉图只在这次运行里有）；
/// 之后每次截新的一屏前，清掉上一屏的原图与打码底图（同一时刻只有一次截图）。
pub fn prepare(dir: &Path, fresh: bool) -> Result<()> {
    std::fs::create_dir_all(dir).map_err(|e| Error::io("无法创建截图目录", dir, e))?;
    let first = !SWEPT.swap(true, Ordering::SeqCst);
    let Ok(entries) = std::fs::read_dir(dir) else { return Ok(()) };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let ours = name.ends_with(".png") && (name.starts_with("screen-") || (first && name.starts_with("pin-")));
        if ours && (first || fresh) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    Ok(())
}

/// 截下点 at 所在的整块屏（不含 Mark 自己的窗口：钉在屏上的图、把手都不进来），写进 dir：
/// screen-<n>.png 原分辨率，screen-<n>-blur.png 缩到 1/BLUR（打码用）。
pub fn snap(at: Point, dir: &Path) -> Result<Snap> {
    prepare(dir, true)?;
    let still = platform::freeze(at, false)?;
    let frame = platform::covered(&still);
    let (pw, ph) = platform::pixels(&still);
    if frame.w <= 0.0 || pw == 0 {
        return Err(Error::new("这块屏截不到画面"));
    }
    let n = SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let image = dir.join(format!("screen-{n}.png"));
    platform::write_png(&platform::region(&still, frame, pw, ph)?, &image)?;
    let blur = dir.join(format!("screen-{n}-blur.png"));
    let (bw, bh) = ((pw / BLUR).max(1), (ph / BLUR).max(1));
    platform::write_png(&platform::region(&still, frame, bw, bh)?, &blur)?;
    Ok(Snap {
        frame,
        scale: pw as f64 / frame.w,
        image: image.to_string_lossy().into_owned(),
        blur: blur.to_string_lossy().into_owned(),
        blur_scale: bw as f64 / frame.w,
    })
}

/// PNG 头里的宽高；不是 PNG 为 None。
pub fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    if bytes.len() < 24 || bytes[..8] != SIGNATURE || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let h = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    (w > 0 && h > 0).then_some((w, h))
}

/// 界面画好的 PNG 字节写到 dest（先写临时文件再改名，半截的文件不会出现）。dest 由调用方校验过。
pub fn write_png(bytes: &[u8], dest: &Path) -> Result<Shot> {
    let (w, h) = png_size(bytes).ok_or_else(|| Error::new("给的不是 PNG 图片"))?;
    let tmp = dest.with_extension("png.part");
    std::fs::write(&tmp, bytes).map_err(|e| Error::io("写不了图片", &tmp, e))?;
    std::fs::rename(&tmp, dest).map_err(|e| Error::io("写不了图片", dest, e))?;
    Ok(Shot { path: dest.to_string_lossy().into_owned(), pixels: Size { w: f64::from(w), h: f64::from(h) } })
}

#[cfg(test)]
mod tests {
    use super::*;

    // 1×1 的 PNG：签名 + IHDR
    fn tiny(w: u32, h: u32) -> Vec<u8> {
        let mut b = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
        b.extend_from_slice(b"IHDR");
        b.extend_from_slice(&w.to_be_bytes());
        b.extend_from_slice(&h.to_be_bytes());
        b.extend_from_slice(&[8, 6, 0, 0, 0]);
        b
    }

    #[test]
    fn png_size_reads_the_header_and_refuses_other_bytes() {
        assert_eq!(png_size(&tiny(640, 400)), Some((640, 400)));
        assert_eq!(png_size(b"GIF89a................"), None);
        assert_eq!(png_size(&tiny(0, 4)), None);
    }

    #[test]
    fn write_png_lands_whole_and_reports_pixels() {
        let dir = std::env::temp_dir().join(format!("mark-snip-write-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dest = dir.join("001-paste.png");
        let shot = write_png(&tiny(3, 2), &dest).unwrap();
        assert_eq!(shot.pixels, Size { w: 3.0, h: 2.0 });
        assert!(dest.exists() && !dir.join("001-paste.png.part").exists());
        assert!(write_png(b"not a png", &dir.join("x.png")).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn prepare_clears_last_runs_screens_and_pins_once_then_only_screens() {
        let dir = std::env::temp_dir().join(format!("mark-snip-prepare-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["screen-1.png", "screen-1-blur.png", "pin-1.png", "keep.txt"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        // 同一进程里别的测试可能先用过：先当第一次
        SWEPT.store(false, Ordering::SeqCst);
        prepare(&dir, false).unwrap();
        assert!(!dir.join("screen-1.png").exists() && !dir.join("pin-1.png").exists() && dir.join("keep.txt").exists());
        std::fs::write(dir.join("pin-2.png"), b"x").unwrap();
        std::fs::write(dir.join("screen-2.png"), b"x").unwrap();
        prepare(&dir, false).unwrap();
        assert!(dir.join("screen-2.png").exists(), "不截新的一屏时不清");
        prepare(&dir, true).unwrap();
        assert!(!dir.join("screen-2.png").exists() && dir.join("pin-2.png").exists(), "这次运行的钉图留着");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
