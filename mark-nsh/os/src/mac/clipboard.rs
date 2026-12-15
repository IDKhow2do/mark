// [INPUT]: 依赖 AppKit 的 NSPasteboard、ImageIO 的 CGImageSource，capture 的 write_png。
// [OUTPUT]: 提供 clipboard_image：剪贴板里有图就存成 PNG 并返回像素尺寸，没有返回 None；copy_png：把一张 PNG 放上剪贴板（截图的「复制」）。
// [POS]: 在 mac 中支持「把图片粘进批注」与截图、钉图的复制。读剪贴板只在用户粘贴或点「钉住剪贴板图片」时；写只在用户点复制时。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use std::path::Path;

use objc2_app_kit::{NSPasteboard, NSPasteboardTypeFileURL, NSPasteboardTypePNG, NSPasteboardTypeTIFF};
use objc2_core_foundation::{CFData, CFRetained, CFURL};
use objc2_core_graphics::CGImage;
use objc2_foundation::{NSData, NSURL};
use objc2_image_io::CGImageSource;

use super::capture::write_png;
use crate::{Error, Result};
use crate::types::{Shot, Size};

/// 依次试：PNG 数据、TIFF 数据（截图工具与浏览器「复制图片」常给这两种）、指向图片文件的文件 URL（访达里复制文件）。
fn read_image() -> Option<CFRetained<CGImage>> {
    let pasteboard = NSPasteboard::generalPasteboard();
    for kind in unsafe { [NSPasteboardTypePNG, NSPasteboardTypeTIFF] } {
        if let Some(data) = pasteboard.dataForType(kind) {
            let data = CFData::from_bytes(&data.to_vec());
            if let Some(image) = unsafe { CGImageSource::with_data(&data, None) }.and_then(|s| unsafe { s.image_at_index(0, None) }) {
                return Some(image);
            }
        }
    }
    let link = pasteboard.stringForType(unsafe { NSPasteboardTypeFileURL })?;
    let path = NSURL::URLWithString(&link)?.path()?.to_string();
    let url = CFURL::from_file_path(&path)?;
    unsafe { CGImageSource::with_url(&url, None) }.and_then(|s| unsafe { s.image_at_index(0, None) })
}

pub(super) fn clipboard_image(dest: &Path) -> Result<Option<Shot>> {
    let Some(image) = read_image() else { return Ok(None) };
    write_png(&image, dest)?;
    let pixels = Size { w: CGImage::width(Some(&image)) as f64, h: CGImage::height(Some(&image)) as f64 };
    Ok(Some(Shot { path: dest.to_string_lossy().into_owned(), pixels }))
}

/// 把 path 那张 PNG 放上剪贴板（替换原来的内容）。只写 PNG 一种：截图工具与浏览器、聊天软件都认。
pub(super) fn copy_png(path: &Path) -> Result<()> {
    let bytes = std::fs::read(path).map_err(|e| Error::io("读不了要复制的图", path, e))?;
    let pasteboard = NSPasteboard::generalPasteboard();
    pasteboard.clearContents();
    let data = NSData::with_bytes(&bytes);
    if !pasteboard.setData_forType(Some(&data), unsafe { NSPasteboardTypePNG }) {
        return Err(Error::new("剪贴板没接住这张图"));
    }
    Ok(())
}
