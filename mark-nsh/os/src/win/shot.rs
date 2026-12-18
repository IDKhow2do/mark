// [INPUT]: 依赖 GDI 的 BitBlt 取屏、SetWindowDisplayAffinity 暂时把 Mark 的窗口排除在截图外、
//          Windows.Media.Ocr 识字、Win32 剪贴板（"PNG"、CF_DIBV5、CF_DIB、CF_HDROP），png crate 编解码。
// [OUTPUT]: 提供 capture（截图存 PNG）、Still / freeze（选中即冻结整屏）、covered / pixels / region / write_png / read_png（取像素与 PNG 互转，
//           写哪几张图由 crate 的 shots 决定）、
//           ocr（截图后识字）、clipboard_image（剪贴板图片存 PNG）、copy_png（同时写入 PNG 和 DIB）。
// [POS]: 在 win 中按需取像素。落盘一律「临时文件 → 改名」。只经过 cargo check，运行时未验证。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use std::path::Path;

use crate::frozen::{self, Image};

use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Security::Cryptography::CryptographicBuffer;
use windows::Win32::Foundation::{HANDLE, HGLOBAL, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::DwmFlush;
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC,
    DeleteObject, GetDC, GetDIBits, ReleaseDC, SRCCOPY, SelectObject,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW,
};
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
use windows::Win32::System::Ole::{CF_DIB, CF_DIBV5, CF_HDROP};
use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowDisplayAffinity, GetWindowRect, GetWindowThreadProcessId, IsWindowVisible, SetWindowDisplayAffinity,
    WDA_EXCLUDEFROMCAPTURE, WINDOW_DISPLAY_AFFINITY,
};
use windows::core::{BOOL, w};

use super::{monitors, rect_to_logical, to_physical};
use crate::types::{Line, Point, Rect, Shot, Size, TextRead, TextSource};
use crate::{Error, Result};

/// 一块 BGRA 像素，自上而下，每行 w*4 字节。
struct Pixels {
    w: u32,
    h: u32,
    bgra: Vec<u8>,
    /// 这块像素在屏幕上的物理范围。
    phys: RECT,
}

// ============================================================================
//  排除 Mark 的窗口
// ============================================================================

/// 在作用域内把本进程的可见顶层窗口设为 WDA_EXCLUDEFROMCAPTURE，离开时恢复原值。
/// only_full 给出显示器（物理像素）时，只藏盖满它的窗口（拾取层），把手与面板留着：标注 Mark 自己时用。
struct Hidden(Vec<(HWND, WINDOW_DISPLAY_AFFINITY)>);

impl Hidden {
    fn own_windows(only_full: Option<RECT>) -> Self {
        unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
            let list = unsafe { &mut *(data.0 as *mut Vec<HWND>) };
            let mut pid = 0u32;
            unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
            if pid == std::process::id() && unsafe { IsWindowVisible(hwnd) }.as_bool() {
                list.push(hwnd);
            }
            true.into()
        }
        let mut list: Vec<HWND> = Vec::new();
        let _ = unsafe { EnumWindows(Some(collect), LPARAM(&mut list as *mut _ as isize)) };
        if let Some(screen) = only_full {
            list.retain(|&hwnd| {
                let mut r = RECT::default();
                unsafe { GetWindowRect(hwnd, &mut r) }.is_ok()
                    && r.right - r.left >= screen.right - screen.left
                    && r.bottom - r.top >= screen.bottom - screen.top
            });
        }
        let mut changed = Vec::new();
        for hwnd in list {
            let mut before = 0u32;
            let _ = unsafe { GetWindowDisplayAffinity(hwnd, &mut before) };
            if unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) }.is_ok() {
                changed.push((hwnd, WINDOW_DISPLAY_AFFINITY(before)));
            }
        }
        if !changed.is_empty() {
            // 等合成器出一帧新画面，截到的才是排除后的屏幕。
            let _ = unsafe { DwmFlush() };
        }
        Hidden(changed)
    }
}

impl Drop for Hidden {
    fn drop(&mut self) {
        for (hwnd, before) in &self.0 {
            let _ = unsafe { SetWindowDisplayAffinity(*hwnd, *before) };
        }
    }
}

/// 点所在显示器的物理像素范围；找不到时用主屏。
fn monitor_px(p: Point) -> RECT {
    let (x, y, _) = to_physical(p);
    let all = monitors();
    let inside = |m: &&super::Monitor| x >= m.phys.left && x < m.phys.right && y >= m.phys.top && y < m.phys.bottom;
    all.iter().find(inside).or_else(|| all.iter().find(|m| m.primary)).map(|m| m.phys).unwrap_or_default()
}

// ============================================================================
//  取屏
// ============================================================================

fn grab(rect: Rect, include_self: bool) -> Result<Pixels> {
    let (x0, y0, x1, y1) = super::pixel_bounds(&monitors(), rect);
    let (w, h) = ((x1 - x0).max(0), (y1 - y0).max(0));
    if w == 0 || h == 0 {
        return Err(Error::new("截图范围为空"));
    }
    let _hidden = Hidden::own_windows(include_self.then(|| monitor_px(rect.center())));
    unsafe {
        let screen = GetDC(None);
        let memory = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, w, h);
        let old = SelectObject(memory, bitmap.into());
        let copied = BitBlt(memory, 0, 0, w, h, Some(screen), x0, y0, SRCCOPY | CAPTUREBLT);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // 负数：自上而下
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bgra = vec![0u8; (w * h * 4) as usize];
        let rows = GetDIBits(memory, bitmap, 0, h as u32, Some(bgra.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS);
        SelectObject(memory, old);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        copied.map_err(|e| Error::new(format!("截图失败：{e}")))?;
        if rows == 0 {
            return Err(Error::new("读取截图像素失败"));
        }
        // 屏幕 DC 的 alpha 无意义，统一置为不透明。
        for px in bgra.as_chunks_mut::<4>().0 {
            px[3] = 255;
        }
        Ok(Pixels { w: w as u32, h: h as u32, bgra, phys: RECT { left: x0, top: y0, right: x1, bottom: y1 } })
    }
}

// ============================================================================
//  PNG 落盘
// ============================================================================

fn encode_png(w: u32, h: u32, rgba: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, w, h);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let fail = |e: png::EncodingError| Error::new(format!("PNG 编码失败：{e}"));
    let mut writer = encoder.write_header().map_err(fail)?;
    writer.write_image_data(rgba).map_err(fail)?;
    writer.finish().map_err(fail)?;
    Ok(out)
}

/// 读 PNG 头里的宽高；不是 PNG 返回 None。
fn png_size(bytes: &[u8]) -> Option<Size> {
    let decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    let reader = decoder.read_info().ok()?;
    let info = reader.info();
    Some(Size { w: f64::from(info.width), h: f64::from(info.height) })
}

/// 先写同目录临时文件再改名，崩溃不留半张图。
fn write_atomic(dest: &Path, bytes: &[u8]) -> Result<()> {
    let temp = dest.with_extension(format!("{}.tmp.png", std::process::id()));
    std::fs::write(&temp, bytes).map_err(|e| Error::io("无法写图片", &temp, e))?;
    std::fs::rename(&temp, dest).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        Error::io("无法保存图片", dest, e)
    })
}

fn save_bgra(w: u32, h: u32, bgra: &[u8], dest: &Path) -> Result<Shot> {
    let mut rgba = bgra.to_vec();
    for px in rgba.as_chunks_mut::<4>().0 {
        px.swap(0, 2);
    }
    write_atomic(dest, &encode_png(w, h, &rgba)?)?;
    Ok(Shot { path: dest.to_string_lossy().into_owned(), pixels: Size { w: f64::from(w), h: f64::from(h) } })
}

pub(super) fn capture(rect: Rect, dest: &Path, include_self: bool) -> Result<Shot> {
    let px = grab(rect, include_self)?;
    save_bgra(px.w, px.h, &px.bgra, dest)
}

// ============================================================================
//  选中即冻结：整块屏的像素先留在内存里，确认时切图落盘
// ============================================================================

/// 冻结的一整屏：RGBA 像素与它覆盖的全局范围。
pub struct Still {
    w: usize,
    h: usize,
    rgba: Vec<u8>,
    covered: Rect,
}

/// 截下点 at 所在的整块屏。
pub(super) fn freeze(at: Point, include_self: bool) -> Result<Still> {
    let covered = super::display_at(at).frame;
    let mut px = grab(covered, include_self)?;
    for p in px.bgra.as_chunks_mut::<4>().0 {
        p.swap(0, 2);
    }
    Ok(Still { w: px.w as usize, h: px.h as usize, rgba: px.bgra, covered })
}

pub fn covered(still: &Still) -> Rect {
    still.covered
}

pub fn pixels(still: &Still) -> (usize, usize) {
    (still.w, still.h)
}

/// 冻结整屏里 area（全局 pt）那块，缩到 w×h 像素。像素运算用 frozen 的纯 Rust 版本。
pub fn region(still: &Still, area: Rect, w: usize, h: usize) -> Result<Image> {
    let px = frozen::place(&area, &still.covered, (still.w, still.h)).ok_or_else(|| Error::new("截图范围不在这块屏上"))?;
    let part = frozen::crop_rgba(&still.rgba, still.w, px);
    let (w, h) = (w.max(1), h.max(1));
    let px_out = if (w, h) == (px.w, px.h) { part } else { frozen::shrink_rgba(&part, px.w, px.h, w, h) };
    Ok(Image { w, h, px: px_out })
}

pub fn write_png(image: &Image, dest: &Path) -> Result<()> {
    write_atomic(dest, &encode_png(image.w as u32, image.h as u32, &image.px)?)
}

/// 读 PNG 成 RGBA（只认 8 位 RGBA / RGB，Mark 自己写的都是 RGBA）。
pub fn read_png(path: &Path) -> Result<Image> {
    let bytes = std::fs::read(path).map_err(|e| Error::io("读不了图片", path, e))?;
    decode_png(&bytes)
}

fn decode_png(bytes: &[u8]) -> Result<Image> {
    let fail = |e: png::DecodingError| Error::new(format!("PNG 解码失败：{e}"));
    let mut reader = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().map_err(fail)?;
    let mut buf = vec![0; reader.output_buffer_size().ok_or_else(|| Error::new("PNG 太大"))?];
    let info = reader.next_frame(&mut buf).map_err(fail)?;
    let (w, h) = (info.width as usize, info.height as usize);
    let px = match info.color_type {
        png::ColorType::Rgba => buf[..w * h * 4].to_vec(),
        png::ColorType::Rgb => buf[..w * h * 3].chunks(3).flat_map(|p| [p[0], p[1], p[2], 0xff]).collect(),
        other => return Err(Error::new(format!("不支持的 PNG 颜色类型：{other:?}"))),
    };
    Ok(Image { w, h, px })
}

// ============================================================================
//  OCR：Windows.Media.Ocr（按用户语言档案，中文系统含中文）
// ============================================================================

pub(super) fn ocr(rect: Rect) -> Result<TextRead> {
    let px = grab(rect, false)?;
    let fail = |e: windows::core::Error| Error::new(format!("文字识别失败：{e}"));
    let buffer = CryptographicBuffer::CreateFromByteArray(&px.bgra).map_err(fail)?;
    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(&buffer, BitmapPixelFormat::Bgra8, px.w as i32, px.h as i32).map_err(fail)?;
    let engine = OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| Error::new("本机没有可用的文字识别语言"))?;
    let result = engine.RecognizeAsync(&bitmap).map_err(fail)?.join().map_err(fail)?;
    let mut lines = Vec::new();
    for line in result.Lines().map_err(fail)? {
        let text = line.Text().map(|s| s.to_string_lossy()).unwrap_or_default();
        if text.trim().is_empty() {
            continue;
        }
        // 行框 = 各词框的外接矩形；词框是相对截图的物理像素。
        let mut frame: Option<RECT> = None;
        for word in line.Words().map_err(fail)? {
            let Ok(b) = word.BoundingRect() else { continue };
            let r = RECT {
                left: px.phys.left + b.X as i32,
                top: px.phys.top + b.Y as i32,
                right: px.phys.left + (b.X + b.Width).ceil() as i32,
                bottom: px.phys.top + (b.Y + b.Height).ceil() as i32,
            };
            frame = Some(match frame {
                Some(f) => {
                    RECT { left: f.left.min(r.left), top: f.top.min(r.top), right: f.right.max(r.right), bottom: f.bottom.max(r.bottom) }
                }
                None => r,
            });
        }
        let frame = frame.map(rect_to_logical).unwrap_or(rect);
        lines.push(Line { text, frame, cuts: None });
    }
    let text = lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("\n");
    Ok(TextRead { text, source: TextSource::Ocr, lines })
}

// ============================================================================
//  剪贴板图片
// ============================================================================

/// 打开剪贴板，离开作用域时关闭。别的程序占着时重试几次。
struct Clipboard;

impl Clipboard {
    fn open(owner: Option<HWND>) -> Option<Self> {
        for _ in 0..5 {
            if unsafe { OpenClipboard(owner) }.is_ok() {
                return Some(Clipboard);
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        None
    }

    fn bytes(&self, format: u32) -> Option<Vec<u8>> {
        unsafe {
            IsClipboardFormatAvailable(format).ok()?;
            let handle: HANDLE = GetClipboardData(format).ok()?;
            let global = HGLOBAL(handle.0);
            let ptr = GlobalLock(global);
            if ptr.is_null() {
                return None;
            }
            let bytes = std::slice::from_raw_parts(ptr as *const u8, GlobalSize(global)).to_vec();
            let _ = GlobalUnlock(global);
            Some(bytes)
        }
    }

    fn first_file(&self) -> Option<String> {
        unsafe {
            IsClipboardFormatAvailable(u32::from(CF_HDROP.0)).ok()?;
            let handle = GetClipboardData(u32::from(CF_HDROP.0)).ok()?;
            let drop = HDROP(handle.0);
            let mut buf = [0u16; 1024];
            let n = DragQueryFileW(drop, 0, Some(&mut buf));
            (n > 0).then(|| String::from_utf16_lossy(&buf[..n as usize]))
        }
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        let _ = unsafe { CloseClipboard() };
    }
}

// 兼容只读 CF_DIB 的程序。40 字节 BITMAPINFOHEADER，正高度，像素自下而上。
fn clipboard_dib(image: &Image) -> Vec<u8> {
    let mut data = vec![0u8; 40];
    data[0..4].copy_from_slice(&40u32.to_le_bytes());
    data[4..8].copy_from_slice(&(image.w as i32).to_le_bytes());
    data[8..12].copy_from_slice(&(image.h as i32).to_le_bytes());
    data[12..14].copy_from_slice(&1u16.to_le_bytes());
    data[14..16].copy_from_slice(&32u16.to_le_bytes());
    data.reserve(image.px.len());
    for row in image.px.chunks_exact(image.w * 4).rev() {
        for p in row.chunks_exact(4) {
            data.extend_from_slice(&[p[2], p[1], p[0], p[3]]);
        }
    }
    data
}

struct ClipboardBlock(HGLOBAL);
impl Drop for ClipboardBlock {
    fn drop(&mut self) {
        let _ = unsafe { windows::Win32::Foundation::GlobalFree(Some(self.0)) };
    }
}
impl ClipboardBlock {
    fn new(bytes: &[u8]) -> Result<Self> {
        use windows::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc};
        unsafe {
            let block = Self(GlobalAlloc(GMEM_MOVEABLE, bytes.len()).map_err(|_| Error::new("剪贴板内存不足"))?);
            let ptr = GlobalLock(block.0);
            if ptr.is_null() {
                return Err(Error::new("锁定剪贴板内存失败"));
            }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr.cast(), bytes.len());
            let _ = GlobalUnlock(block.0);
            Ok(block)
        }
    }
    fn publish(self, format: u32) -> bool {
        use windows::Win32::System::DataExchange::SetClipboardData;
        if unsafe { SetClipboardData(format, Some(HANDLE(self.0.0))) }.is_err() {
            return false;
        }
        std::mem::forget(self); // 成功后由系统释放
        true
    }
}

pub fn copy_png(path: &Path) -> Result<()> {
    use windows::Win32::System::DataExchange::EmptyClipboard;
    use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, HWND_MESSAGE, WS_OVERLAPPED};
    // 从工作线程调用。清空剪贴板前准备好数据和有效的所有者窗口，退出时先关闭剪贴板。
    struct Owner(HWND);
    impl Drop for Owner {
        fn drop(&mut self) {
            let _ = unsafe { DestroyWindow(self.0) };
        }
    }
    let bytes = std::fs::read(path).map_err(|e| Error::io("读不了图片", path, e))?;
    let dib = ClipboardBlock::new(&clipboard_dib(&decode_png(&bytes)?))?;
    let png = ClipboardBlock::new(&bytes)?;
    let format = unsafe { RegisterClipboardFormatW(w!("PNG")) };
    let owner = Owner(unsafe {
        CreateWindowExW(Default::default(), w!("STATIC"), w!(""), WS_OVERLAPPED, 0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None)
    }.map_err(|_| Error::new("无法创建剪贴板窗口"))?);
    let _clip = Clipboard::open(Some(owner.0)).ok_or_else(|| Error::new("剪贴板被别的程序占用"))?;
    unsafe { EmptyClipboard() }.map_err(|_| Error::new("无法清空剪贴板"))?;
    let png_ok = format != 0 && png.publish(format);
    let dib_ok = dib.publish(u32::from(CF_DIB.0));
    if png_ok || dib_ok { Ok(()) } else { Err(Error::new("无法复制截图")) }
}

#[test]
fn screenshot_png_to_windows_dib_preserves_rows_and_channels() {
    let rgba = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 1, 2, 3, 128];
    let image = decode_png(&encode_png(2, 2, &rgba).unwrap()).unwrap();
    let dib = clipboard_dib(&image);
    assert_eq!(&dib[40..44], &[255, 0, 0, 255]);
    let (w, h, bgra) = dib_to_bgra(&dib).unwrap();
    assert_eq!((w, h), (2, 2));
    assert_eq!(bgra, [0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 3, 2, 1, 128]);
    let _block = ClipboardBlock::new(&dib).unwrap();
}

/// 解出 DIB（BITMAPINFOHEADER 或 V5 头 + 像素）为自上而下的 BGRA。支持 24/32 位未压缩与位域。
fn dib_to_bgra(dib: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let u32_at = |o: usize| dib.get(o..o + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    let header = u32_at(0)? as usize;
    let width = u32_at(4)? as i32;
    let height = u32_at(8)? as i32;
    let bits = u16::from_le_bytes([*dib.get(14)?, *dib.get(15)?]);
    let compression = u32_at(16)?;
    const BI_BITFIELDS: u32 = 3;
    if width <= 0 || height == 0 || !(bits == 24 || bits == 32) || !(compression == BI_RGB.0 || compression == BI_BITFIELDS) {
        return None;
    }
    // 老式 40 字节头配位域时，三个掩码紧跟在头后。
    let offset = header + if compression == BI_BITFIELDS && header == 40 { 12 } else { 0 };
    let (w, h) = (width as usize, height.unsigned_abs() as usize);
    let stride = (w * bits as usize).div_ceil(32) * 4;
    let data = dib.get(offset..offset + stride * h)?;
    let mut bgra = vec![0u8; w * h * 4];
    let step = bits as usize / 8;
    for row in 0..h {
        let src = if height > 0 { h - 1 - row } else { row }; // 正高度是自下而上
        let line = &data[src * stride..src * stride + w * step];
        for (x, p) in line.chunks_exact(step).enumerate() {
            let o = (row * w + x) * 4;
            bgra[o..o + 3].copy_from_slice(&p[..3]);
            bgra[o + 3] = if step == 4 { p[3] } else { 255 };
        }
    }
    // 32 位但 alpha 全为 0：按不透明处理（多数程序不填 alpha）。
    if step == 4 && bgra.as_chunks::<4>().0.iter().all(|p| p[3] == 0) {
        for p in bgra.as_chunks_mut::<4>().0 {
            p[3] = 255;
        }
    }
    Some((w as u32, h as u32, bgra))
}

/// 依次试："PNG" 格式（浏览器、截图工具）、CF_DIBV5、CF_DIB、CF_HDROP 里的第一个 PNG 文件。
pub(super) fn clipboard_image(dest: &Path) -> Result<Option<Shot>> {
    let Some(clip) = Clipboard::open(None) else { return Err(Error::new("剪贴板被别的程序占用")) };
    let png_format = unsafe { RegisterClipboardFormatW(w!("PNG")) };
    if png_format != 0
        && let Some(bytes) = clip.bytes(png_format)
        && let Some(pixels) = png_size(&bytes)
    {
        drop(clip);
        write_atomic(dest, &bytes)?;
        return Ok(Some(Shot { path: dest.to_string_lossy().into_owned(), pixels }));
    }
    for format in [CF_DIBV5, CF_DIB] {
        if let Some((w, h, bgra)) = clip.bytes(u32::from(format.0)).and_then(|d| dib_to_bgra(&d)) {
            drop(clip);
            return save_bgra(w, h, &bgra, dest).map(Some);
        }
    }
    if let Some(file) = clip.first_file() {
        drop(clip);
        // 只认 PNG 文件：解码其他格式需要更多依赖，先不做。
        let Ok(bytes) = std::fs::read(&file) else { return Ok(None) };
        let Some(pixels) = png_size(&bytes) else { return Ok(None) };
        write_atomic(dest, &bytes)?;
        return Ok(Some(Shot { path: dest.to_string_lossy().into_owned(), pixels }));
    }
    Ok(None)
}
