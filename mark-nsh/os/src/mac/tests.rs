// [INPUT]: 依赖 mac 的各子模块；开发依赖 CoreText 画一行合成文字。
// [OUTPUT]: 提供 macOS 系统层的 cargo test：不需授权的直接断言，需要授权的没有就跳过并说明。
// [POS]: 在 mac 中守住「权限缺失时也能给出可解释的结果」「识字链路可用」「冻结的整屏能切出带朱红框的全貌与原分辨率局部」与「认得 iCloud 云盘」。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use objc2_core_foundation::{CFAttributedString, CFBoolean, CFDictionary, CFRetained, CFString, CFType, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGBitmapContextCreate, CGBitmapContextCreateImage, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo};
use objc2_core_text::{CTFont, CTLine, kCTFontAttributeName, kCTForegroundColorFromContextAttributeName};

use super::{ax, capture, ocr, screen};
use crate::types::{Point, Rect, TextSource};

/// 白底黑字的一行合成图。text 为空时只有白底。
fn line_image(text: &str, w: usize, h: usize) -> CFRetained<CGImage> {
    let space = CGColorSpace::new_device_rgb();
    let ctx = unsafe { CGBitmapContextCreate(std::ptr::null_mut(), w, h, 8, 0, space.as_deref(), CGImageAlphaInfo::NoneSkipLast.0) }
        .expect("位图上下文");
    CGContext::set_rgb_fill_color(Some(&ctx), 1.0, 1.0, 1.0, 1.0);
    CGContext::fill_rect(Some(&ctx), CGRect { origin: CGPoint { x: 0.0, y: 0.0 }, size: CGSize { width: w as f64, height: h as f64 } });
    if !text.is_empty() {
        CGContext::set_rgb_fill_color(Some(&ctx), 0.0, 0.0, 0.0, 1.0);
        let font = unsafe { CTFont::with_name(&CFString::from_static_str("PingFang SC"), 28.0, std::ptr::null()) };
        let keys: [&CFString; 2] = unsafe { [kCTFontAttributeName, kCTForegroundColorFromContextAttributeName] };
        let values: [&CFType; 2] = [&font, CFBoolean::new(true)];
        let attrs = CFDictionary::<CFString, CFType>::from_slices(&keys, &values);
        let string = unsafe { CFAttributedString::new(None, Some(&CFString::from_str(text)), Some(attrs.as_ref())) }.expect("富文本");
        let line = unsafe { CTLine::with_attributed_string(&string) };
        CGContext::set_text_position(Some(&ctx), 8.0, 10.0);
        unsafe { line.draw(&ctx) };
    }
    CGBitmapContextCreateImage(Some(&ctx)).expect("合成图")
}

#[test]
fn permissions_answer_without_prompting() {
    // 只查不弹：没有授权也应立刻返回。
    let p = super::permissions();
    println!("辅助功能={} 屏幕录制={}", p.accessibility, p.screen);
}

#[test]
fn pointer_is_on_some_display() {
    let p = super::pointer();
    let d = screen::display_at(p);
    assert!(d.frame.w > 0.0 && d.frame.h > 0.0 && d.scale >= 1.0, "{d:?}");
}

#[test]
fn hit_test_returns_display_and_explainable_chain() {
    // 主屏底部中间：通常是 Dock（有授权时给出 AXDockItem / AXList），否则是窗口或桌面。
    let main = screen::display_of(objc2_core_graphics::CGMainDisplayID());
    let points = [
        Point { x: main.frame.x + main.frame.w / 2.0, y: main.frame.y + main.frame.h - 4.0 },
        Point { x: main.frame.x + 40.0, y: main.frame.y + 10.0 },
    ];
    for p in points {
        let t = super::hit_test(p).expect("hitTest 不应出错");
        assert!(t.display.frame.w > 0.0, "{t:?}");
        assert!(t.display.frame.contains(p), "点应落在返回的显示器里：{t:?}");
        let roles: Vec<&str> = t.chain.iter().map(|e| e.role.as_str()).collect();
        println!("({}, {}) 应用={:?} 链={roles:?}", p.x, p.y, t.app.as_ref().map(|a| &a.name));
        match t.chain.first() {
            // 链非空：最深元素包含该点（容 1pt），最外层是窗口、菜单栏或 Dock 列表。
            Some(deepest) => {
                let f = deepest.frame;
                assert!(Rect { x: f.x - 1.0, y: f.y - 1.0, w: f.w + 2.0, h: f.h + 2.0 }.contains(p), "{t:?}");
                assert!(t.app.is_some() || roles == ["AXMenuBar"], "有链就有应用（菜单栏空白除外）：{t:?}");
            }
            // 链为空只有一种解释：点下是桌面。
            None => assert!(t.app.is_none() && t.window.is_none(), "{t:?}"),
        }
        if !ax::trusted() {
            assert!(t.chain.len() <= 1, "没有辅助功能授权时最多到窗口一层：{t:?}");
        }
    }
}

fn window(pid: i32, layer: i64, bounds: Rect, owner: &str) -> screen::WindowInfo {
    screen::WindowInfo { pid, layer, bounds, title: None, owner: Some(owner.into()) }
}

#[test]
fn desktop_widget_never_beats_the_app_window_above_it_and_banners_stay_on_top() {
    let widget = || window(597, -2147483601, Rect { x: 188.0, y: 41.0, w: 180.0, h: 180.0 }, "Notification Center");
    let app = || window(75837, 0, Rect { x: 213.0, y: 127.0, w: 1200.0, h: 800.0 }, "App");
    let other = || window(4242, 0, Rect { x: 0.0, y: 33.0, w: 1728.0, h: 994.0 }, "Other");
    // 列表把小组件排到了应用窗口前面：仍是应用窗口在前，同层的次序不变
    let order: Vec<i32> = screen::front_to_back(vec![widget(), app(), other()]).iter().map(|w| w.pid).collect();
    assert_eq!(order, vec![75837, 4242, 597]);
    // 通知横幅（层级高于普通窗口）在一切之上
    let banner = window(597, 23, Rect { x: 1350.0, y: 40.0, w: 360.0, h: 80.0 }, "Notification Center");
    let order: Vec<i64> = screen::front_to_back(vec![app(), widget(), banner]).iter().map(|w| w.layer).collect();
    assert_eq!(order, vec![23, 0, -2147483601]);
}

#[test]
fn layout_gives_monotonic_per_character_cuts_inside_the_line() {
    // 「框文字」按字选：每行给 len+1 个分界，单调不减、落在行内，且确实把字分开了（不是全堆在两头）
    let image = line_image("ALPHA 甲乙丙丁 one", 600, 46);
    let covered = Rect { x: 100.0, y: 200.0, w: 300.0, h: 23.0 };
    let read = ocr::layout(&image, covered).expect("Vision 可用");
    let line = read.lines.iter().find(|l| l.text.contains("ALPHA")).expect("读到那一行");
    let cuts = line.cuts.as_ref().expect("layout 带分界");
    assert_eq!(cuts.len(), line.text.encode_utf16().count() + 1, "{line:?}");
    assert!(cuts.windows(2).all(|w| w[0] <= w[1]), "单调：{cuts:?}");
    let (l, r) = (line.frame.x, line.frame.x + line.frame.w);
    assert!(cuts.iter().all(|x| *x >= l - 0.01 && *x <= r + 0.01), "在行内：{cuts:?}");
    let mid = cuts[line.text.encode_utf16().count() / 2];
    assert!(mid > l + (r - l) * 0.2 && mid < l + (r - l) * 0.8, "中间那个字在行中段：{mid} {l}..{r}");
    // recognize 不给分界
    assert!(ocr::recognize(&image, covered).unwrap().lines.iter().all(|l| l.cuts.is_none()));
}

#[test]
fn ocr_reads_synthetic_line_and_maps_frames() {
    // 不需要任何授权：直接把合成图交给 Vision。
    let image = line_image("自动检查 查看差异", 300, 46);
    let covered = Rect { x: 1000.0, y: 500.0, w: 150.0, h: 23.0 };
    let read = ocr::recognize(&image, covered).expect("Vision 可用");
    assert_eq!(read.source, TextSource::Ocr);
    assert!(read.text.contains("自动检查") && read.text.contains("查看"), "{read:?}");
    for line in &read.lines {
        // 行框换算回全局坐标后应落在覆盖范围附近。
        let f = line.frame;
        assert!(f.x >= covered.x - 2.0 && f.x + f.w <= covered.x + covered.w + 2.0, "{line:?}");
        assert!(f.y >= covered.y - 2.0 && f.y + f.h <= covered.y + covered.h + 2.0, "{line:?}");
    }
    let blank = ocr::recognize(&line_image("", 300, 46), covered).expect("Vision 可用");
    assert!(blank.text.is_empty() && blank.lines.is_empty(), "{blank:?}");
}

#[test]
fn capture_writes_png_when_screen_allowed() {
    if !capture::screen_allowed() {
        println!("跳过：本进程（终端）没有「屏幕录制」授权，无法验证截图。");
        return;
    }
    let dir = std::env::temp_dir().join(format!("mark-os-capture-{}", std::process::id()));
    let dest = dir.join("shot.png");
    let main = screen::display_of(objc2_core_graphics::CGMainDisplayID());
    let rect = Rect { x: main.frame.x + 10.0, y: main.frame.y + 10.0, w: 120.0, h: 80.0 };
    let shot = crate::capture(rect, dest.to_str().unwrap(), false).expect("截图");
    let bytes = std::fs::read(&dest).expect("PNG 已写入");
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
    assert_eq!(shot.pixels.w, (120.0 * main.scale).round(), "{shot:?}");
    assert_eq!(shot.pixels.h, (80.0 * main.scale).round(), "{shot:?}");
    // 没有临时文件残留。
    let leftovers: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().filter(|e| e.file_name() != "shot.png").collect();
    assert!(leftovers.is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reshoot_says_not_found_for_a_window_that_is_not_there() {
    if !capture::screen_allowed() {
        println!("跳过：本进程（终端）没有「屏幕录制」授权，无法验证找回窗口。");
        return;
    }
    // 不存在的应用：找不回，不报错；也不写图
    assert!(capture::window("dev.stem.mark.none", "没有这扇窗口").expect("查窗口").is_none());
    let dir = std::env::temp_dir().join(format!("mark-os-reshoot-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let spec = crate::types::Reshoot {
        bundle: "dev.stem.mark.none".into(),
        title: "没有这扇窗口".into(),
        was: Rect { x: 0.0, y: 0.0, w: 100.0, h: 100.0 },
        area: Rect { x: 10.0, y: 10.0, w: 20.0, h: 20.0 },
        before: dir.join("before.png").to_string_lossy().into_owned(),
        dest: dir.join("after.png").to_string_lossy().into_owned(),
    };
    assert_eq!(crate::reshoot(spec).expect("没找到不是错误"), None);
    assert!(!dir.join("after.png").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

/// 读回一张 PNG：宽、高与某个像素的 RGB。
fn pixel_of(path: &std::path::Path, x: usize, y: usize) -> (usize, usize, [u8; 3]) {
    use objc2_core_foundation::CFURL;
    use objc2_image_io::CGImageSource;
    let url = CFURL::from_file_path(path).expect("路径");
    let source = unsafe { CGImageSource::with_url(&url, None) }.expect("读 PNG");
    let image = unsafe { source.image_at_index(0, None) }.expect("图");
    let (w, h) = (CGImage::width(Some(&image)), CGImage::height(Some(&image)));
    let space = CGColorSpace::new_device_rgb();
    let ctx = unsafe { CGBitmapContextCreate(std::ptr::null_mut(), w, h, 8, 0, space.as_deref(), CGImageAlphaInfo::NoneSkipLast.0) }
        .expect("位图");
    CGContext::draw_image(Some(&ctx), CGRect { origin: CGPoint { x: 0.0, y: 0.0 }, size: CGSize { width: w as f64, height: h as f64 } }, Some(&image));
    let stride = objc2_core_graphics::CGBitmapContextGetBytesPerRow(Some(&ctx));
    let data = objc2_core_graphics::CGBitmapContextGetData(Some(&ctx)) as *const u8;
    let px = unsafe { std::slice::from_raw_parts(data, stride * h) };
    let i = y * stride + x * 4;
    (w, h, [px[i], px[i + 1], px[i + 2]])
}

#[test]
fn freeze_then_keep_writes_base_crop_and_overview() {
    if !capture::screen_allowed() {
        println!("跳过：本进程（终端）没有「屏幕录制」授权，无法验证冻结截图。");
        return;
    }
    let dir = std::env::temp_dir().join(format!("mark-os-frozen-{}", std::process::id()));
    let path = |name: &str| dir.join(name).to_string_lossy().into_owned();
    let main = screen::display_of(objc2_core_graphics::CGMainDisplayID());
    let f = main.frame;
    let at = Point { x: f.x + f.w / 2.0, y: f.y + f.h / 2.0 };
    let context = Rect { x: f.x + 100.0, y: f.y + 100.0, w: 800.0, h: 500.0 };
    let mark = Rect { x: f.x + 300.0, y: f.y + 250.0, w: 200.0, h: 100.0 };
    let spec = crate::types::Keep {
        crop: mark,
        context,
        marks: vec![crate::types::OverviewMark { rect: mark, label: "7".into(), ..Default::default() }],
        crop_dest: Some(path("007-crop.png")),
        context_dest: Some(path("007-context.png")),
        base_dest: Some(path("base-1.png")),
        ..Default::default()
    };
    // 第一次：写下窗口底图（1× 逻辑点），不写全貌图；局部图是原分辨率
    let kept = crate::keep_frozen(crate::freeze(at, false).expect("冻结"), spec.clone()).expect("落盘");
    assert_eq!(kept.scene, "new");
    assert_eq!(kept.shots.len(), 1, "{kept:?}");
    assert!(kept.shots[0].path.ends_with("007-crop.png"));
    if kept.shots[0].pixels.w != (200.0 * main.scale).round() {
        // 屏上这一块是纯色（CI 的空桌面）：改切它周围 400×300，框画在正中，左边线外侧一像素是朱红
        assert_eq!(kept.shots[0].pixels.w, (400.0 * main.scale).round(), "{kept:?}");
        let (x, y) = ((100.0 * main.scale) as usize - 1, (150.0 * main.scale) as usize);
        assert_eq!(pixel_of(std::path::Path::new(&kept.shots[0].path), x, y).2, crate::frozen::VERMILION);
    }
    let (bw, bh, _) = pixel_of(std::path::Path::new(&path("base-1.png")), 0, 0);
    assert_eq!((bw, bh), (800, 500));
    // 要全貌图时：带细朱红框，框左边线外侧一像素是朱红，框里不压
    let id = crate::freeze(at, false).expect("冻结");
    let crowded = vec![crate::types::Base { path: path("base-1.png"), crowded: true }];
    let kept = crate::keep_frozen(id, crate::types::Keep { bases: crowded, crop_dest: None, ..spec.clone() }).expect("落盘");
    assert_eq!((kept.scene.as_str(), kept.base), ("same", Some(0)), "{kept:?}");
    assert!(kept.shots.len() == 1 && kept.shots[0].path.ends_with("007-context.png"), "{kept:?}");
    let (x, y) = ((mark.x - context.x) as usize - 1, (mark.y - context.y + mark.h / 2.0) as usize);
    assert_eq!(pixel_of(std::path::Path::new(&kept.shots[0].path), x, y).2, crate::frozen::VERMILION);
    // 用过即释放：同一编号再用报错；放弃一个不存在的编号不报错
    assert!(crate::keep_frozen(id, spec).is_err());
    crate::drop_frozen(id);
    // 概览图：底图上画两条的框与编号
    let shot = crate::render_overview(crate::types::Overview {
        base: path("base-1.png"),
        covered: context,
        marks: vec![
            crate::types::OverviewMark { rect: mark, label: "1".into(), ..Default::default() },
            crate::types::OverviewMark { rect: Rect { x: mark.x + 260.0, ..mark }, label: "2".into(), ..Default::default() },
        ],
        dest: path("overview-1.png"),
    })
    .expect("概览图");
    assert_eq!((shot.pixels.w, shot.pixels.h), (800.0, 500.0));
    assert_eq!(pixel_of(std::path::Path::new(&shot.path), x, y).2, crate::frozen::VERMILION);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn capture_rejects_bad_destinations() {
    let r = Rect { x: 0.0, y: 0.0, w: 10.0, h: 10.0 };
    assert!(crate::capture(r, "relative.png", false).is_err());
    assert!(crate::capture(r, "/tmp/not-png.jpg", false).is_err());
    assert!(crate::capture(Rect { w: 0.0, ..r }, "/tmp/zero.png", false).is_err());
}

#[test]
fn cloud_place_knows_icloud_drive_and_not_a_plain_folder() {
    // 只读路径与系统属性，不建文件夹
    let home = std::env::var("HOME").unwrap();
    let icloud = format!("{home}/Library/Mobile Documents/com~apple~CloudDocs/Mark");
    assert_eq!(crate::cloud_place(&icloud).as_deref(), Some("iCloud 云盘"));
    assert_eq!(crate::cloud_place("/tmp/mark-root-test/Mark"), None);
}

#[test]
fn snap_writes_the_whole_screen_at_native_size_and_a_small_blur_base() {
    if !capture::screen_allowed() {
        println!("跳过：本进程（终端）没有「屏幕录制」授权，无法验证截图。");
        return;
    }
    let dir = std::env::temp_dir().join(format!("mark-os-snip-{}", std::process::id()));
    let main = screen::display_of(objc2_core_graphics::CGMainDisplayID());
    let f = main.frame;
    let snap = crate::snap_screen(Point { x: f.x + 10.0, y: f.y + 10.0 }, &dir.to_string_lossy()).expect("截图");
    assert_eq!(snap.frame, f);
    assert_eq!(snap.scale, main.scale);
    let (w, h, _) = pixel_of(std::path::Path::new(&snap.image), 0, 0);
    assert_eq!((w as f64, h as f64), ((f.w * main.scale).round(), (f.h * main.scale).round()));
    let (bw, _, _) = pixel_of(std::path::Path::new(&snap.blur), 0, 0);
    assert_eq!(bw, w / crate::snip::BLUR);
    // 再截一屏：上一屏的两张图清掉
    let again = crate::snap_screen(Point { x: f.x + 10.0, y: f.y + 10.0 }, &dir.to_string_lossy()).expect("再截");
    assert!(!std::path::Path::new(&snap.image).exists() && std::path::Path::new(&again.image).exists());
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn tcc_service_matches_macos_tccutil_names() {
    use crate::types::PermissionKind;
    assert_eq!(super::tcc_service(PermissionKind::Accessibility), "Accessibility");
    assert_eq!(super::tcc_service(PermissionKind::Screen), "ScreenCapture");
    assert_eq!(super::tcc_service(PermissionKind::Microphone), "Microphone");
    assert_eq!(super::tcc_service(PermissionKind::Speech), "SpeechRecognition");
}

#[test]
fn ad_hoc_bundle_id_reads_ad_hoc_app_and_skips_missing_or_incomplete() {
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    let dir = std::env::temp_dir().join(format!("mark-os-tcc-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let make = |name: &str, bundle_id: Option<&str>, sign: bool| {
        let app = dir.join(format!("{name}.app"));
        let macos = app.join("Contents/MacOS");
        std::fs::create_dir_all(&macos).unwrap();
        let id_xml = bundle_id.map(|id| format!("<key>CFBundleIdentifier</key><string>{id}</string>")).unwrap_or_default();
        std::fs::write(
            app.join("Contents/Info.plist"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string>{id_xml}<key>CFBundlePackageType</key><string>APPL</string></dict></plist>"#
            ),
        )
        .unwrap();
        let exe = macos.join("run");
        std::fs::write(&exe, "#!/bin/sh\necho ok\n").unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        if sign {
            let signed = Command::new("/usr/bin/codesign").args(["-s", "-", "--force"]).arg(&app).output().unwrap();
            assert!(signed.status.success(), "{}", String::from_utf8_lossy(&signed.stderr));
        }
        app
    };

    let ad_hoc = make("AdHoc", Some("dev.mark.tcctest"), true);
    let no_id = make("NoId", None, true);
    let unsigned = make("Unsigned", Some("dev.mark.unsigned"), false);

    assert_eq!(super::ad_hoc_bundle_id(&ad_hoc).as_deref(), Some("dev.mark.tcctest"));
    assert_eq!(super::ad_hoc_bundle_id(&no_id), None);
    assert_eq!(super::ad_hoc_bundle_id(&unsigned), None);
    assert_eq!(super::ad_hoc_bundle_id(&dir.join("Missing.app")), None);
    std::fs::remove_dir_all(&dir).unwrap();
}
