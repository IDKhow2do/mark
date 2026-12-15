// [INPUT]: 依赖 mark_os 的 Rust 门面（与 TSX 调到的是同一套函数）。
// [OUTPUT]: 提供手动探针：把 hitTest / readText / capture 等结果打印成 JSON。
// [POS]: mark-os 的人工验收工具。在真实应用上试「指得多深」，不进应用包。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 用法（在 mark-nsh/os 下）：
//   cargo run --example probe -- permissions
//   cargo run --example probe -- pointer
//   cargo run --example probe -- hit <x> <y>          点下的元素链（chain[0] 最深）
//   cargo run --example probe -- watch [秒数]         每秒打印指针下的元素链，移动鼠标去试各个应用
//   cargo run --release --example probe -- bench <x> <y> [次数] [步长]
//                                                     悬停耗时：从 (x,y) 起每次右移「步长」pt，打印 p50 / p95 / 最大值
//   cargo run --example probe -- selection             前台应用当前选中的文字
//   cargo run --example probe -- read <x> <y> <w> <h>  框内文字：先原生选区，再 OCR
//   cargo run --example probe -- capture <x> <y> <w> <h> <dest.png> [self]   self：保留 Mark 自己的窗口
//   cargo run --example probe -- clip <dest.png>                剪贴板里的图片存成 PNG（没有图打印 null）
// 终端（Terminal / iTerm / 编辑器）本身要有「辅助功能」和「屏幕录制」授权，探针才看得到别的应用。

use std::process::ExitCode;

use mark_os::types::{Point, Rect};

fn num(args: &[String], i: usize) -> f64 {
    args.get(i).and_then(|s| s.parse().ok()).unwrap_or_else(|| panic!("第 {i} 个参数要是数字"))
}

fn print<T: serde::Serialize>(value: &T) -> Result<(), mark_os::Error> {
    println!("{}", serde_json::to_string_pretty(value).unwrap_or_default());
    Ok(())
}

/// 悬停耗时：同一进程里连续调用，和 Mark 里一样吃到缓存。
fn bench(args: &[String]) -> Result<(), mark_os::Error> {
    let (x, y) = (num(args, 1), num(args, 2));
    let n: usize = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(200);
    let step: f64 = args.get(4).and_then(|s| s.parse().ok()).unwrap_or(0.0);
    let mut ms = Vec::with_capacity(n);
    let mut depth = Vec::with_capacity(n);
    for i in 0..n {
        let p = Point { x: x + step * (i % 100) as f64, y };
        let started = std::time::Instant::now();
        let t = mark_os::hit_test(p)?;
        ms.push(started.elapsed().as_secs_f64() * 1000.0);
        depth.push(t.chain.len());
    }
    let first = ms[0];
    ms.sort_by(f64::total_cmp);
    let at = |q: f64| ms[((ms.len() - 1) as f64 * q).round() as usize];
    println!(
        "hitTest ×{n}（步长 {step}pt）：首次 {first:.2} ms，p50 {:.2} ms，p95 {:.2} ms，最大 {:.2} ms；链深 {}..{}",
        at(0.5),
        at(0.95),
        at(1.0),
        depth.iter().min().unwrap_or(&0),
        depth.iter().max().unwrap_or(&0)
    );
    let started = std::time::Instant::now();
    for _ in 0..n {
        mark_os::pointer();
    }
    println!("pointer ×{n}：平均 {:.4} ms", started.elapsed().as_secs_f64() * 1000.0 / n as f64);
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let rect = |at: usize| Rect { x: num(&args, at), y: num(&args, at + 1), w: num(&args, at + 2), h: num(&args, at + 3) };
    let result: Result<(), mark_os::Error> = match args.first().map(String::as_str) {
        Some("permissions") => print(&mark_os::permissions()),
        Some("pointer") => print(&mark_os::pointer()),
        Some("hit") => mark_os::hit_test(Point { x: num(&args, 1), y: num(&args, 2) }).and_then(|t| print(&t)),
        Some("watch") => {
            let seconds = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(10u64);
            for _ in 0..seconds {
                let p = mark_os::pointer();
                match mark_os::hit_test(p) {
                    Ok(t) => {
                        let app = t.app.as_ref().map(|a| a.name.as_str()).unwrap_or("桌面");
                        let chain: Vec<String> = t
                            .chain
                            .iter()
                            .map(|e| format!("{}{}", e.role, e.label.as_ref().map(|l| format!("「{l}」")).unwrap_or_default()))
                            .collect();
                        println!("({:.0},{:.0}) {app}: {}", p.x, p.y, chain.join(" ‹ "));
                    }
                    Err(e) => println!("({:.0},{:.0}) 出错：{e}", p.x, p.y),
                }
                std::thread::sleep(std::time::Duration::from_secs(1));
            }
            Ok(())
        }
        Some("bench") => bench(&args),
        Some("selection") => print(&mark_os::selected_text()),
        Some("read") => mark_os::read_text(rect(1)).and_then(|t| print(&t)),
        Some("capture") => {
            let dest = args.get(5).cloned().unwrap_or_else(|| panic!("缺少目标路径"));
            mark_os::capture(rect(1), &dest, args.get(6).is_some_and(|a| a == "self")).and_then(|s| print(&s))
        }
        Some("clip") => {
            mark_os::clipboard_image(args.get(1).map(String::as_str).unwrap_or_else(|| panic!("缺少目标路径"))).and_then(|s| print(&s))
        }
        _ => {
            eprintln!(
                "用法：probe permissions | pointer | hit <x> <y> | watch [秒] | bench <x> <y> [次数] [步长] | selection | read <x> <y> <w> <h> | capture <x> <y> <w> <h> <dest.png> [self] | clip <dest.png>"
            );
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("出错：{e}");
            ExitCode::FAILURE
        }
    }
}
