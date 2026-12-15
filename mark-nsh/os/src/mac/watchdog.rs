// [INPUT]: 依赖 AppKit 的 NSApplication / NSWindow / NSEvent（主线程上藏起拾取层、本进程里看 Esc），libdispatch（把活交给主队列），
//          CoreGraphics 的事件监听（已有输入监控授权时另开一条线程看 Esc），std 的线程、计时与 panic 钩子。
// [OUTPUT]: 提供 beat（界面每 250ms 报一次「盖满整屏的层还开着」，关上时报 false；返回期间是否被看门狗救过）与
//           block_main_for_test（只在 MARK_WATCHDOG_TEST=1 时生效：堵住主线程，验收看门狗）。
// [POS]: mark-os 的 macOS 看门狗，不依赖 JS 运行时。拾取层盖满整屏、吃掉键鼠：界面一旦停摆（JS 不再报、主线程卡住、
//        NSH 的线程 panic），它在几秒内把键鼠还给用户：
//        · 1.5 秒收不到报 / 按了 Esc 0.6 秒后层还在 / NSH 的界面代码 panic → 在主队列上让本进程盖满整屏的窗口不接鼠标并收起；
//        · 主队列 1 秒内没接这个活，或层开着时主队列 2 秒不回应 → 记一笔日志，直接退出进程（窗口随之消失）；
//        · 救过之后 3 秒界面还不报 → 同样退出。正式的 Mark（dev.stem.mark）退出前请系统稍后重开它。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use std::ffi::c_void;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSEvent, NSEventMask, NSEventType};

// 不是视觉值：救援的时限
const STALE: Duration = Duration::from_millis(1500); // 多久收不到报算停摆
const ESC_GRACE: Duration = Duration::from_millis(600); // 按了 Esc 之后层还在多久算没人管
const MAIN_TIMEOUT: Duration = Duration::from_millis(1000); // 主队列接救援活的时限
const MAIN_PING: Duration = Duration::from_millis(500); // 层开着时多久问一次主队列
const MAIN_STUCK: Duration = Duration::from_millis(2000); // 主队列多久不回应算卡死
const AFTER_RESCUE: Duration = Duration::from_millis(3000); // 救过之后多久界面还不报就退出
const TICK: Duration = Duration::from_millis(100);
const ESC: u16 = 53;

struct State {
    armed: bool,
    beat: Instant,
    esc: Option<Instant>,
    rescue_sent: Option<Instant>,
    rescued_at: Option<Instant>,
    told: bool, // 救过的事已经告诉界面
    ping_sent: Option<Instant>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
static RESCUE_DONE: AtomicBool = AtomicBool::new(false);
static PING_SEQ: AtomicU64 = AtomicU64::new(0);
static PONG_SEQ: AtomicU64 = AtomicU64::new(0);
static PANICKED: AtomicBool = AtomicBool::new(false);
static STARTED: std::sync::Once = std::sync::Once::new();

fn state() -> std::sync::MutexGuard<'static, Option<State>> {
    STATE.lock().unwrap_or_else(|p| p.into_inner())
}

/// 界面报一次：up 为盖满整屏的层（拾取层、拖把手时的影子层）还开着。返回自上次报以来是否被看门狗救过
/// （救过时层已被收起，界面应退出拾取）。在界面线程上调，很便宜。
pub fn beat(up: bool) -> bool {
    STARTED.call_once(start);
    let mut guard = state();
    let s = guard.get_or_insert_with(|| State {
        armed: false,
        beat: Instant::now(),
        esc: None,
        rescue_sent: None,
        rescued_at: None,
        told: false,
        ping_sent: None,
    });
    s.beat = Instant::now();
    let rescued = s.rescued_at.is_some() && !s.told;
    if rescued {
        s.told = true;
    }
    if !up {
        // 层关了：清掉一切，下次打开重新算
        *s = State { armed: false, beat: Instant::now(), esc: None, rescue_sent: None, rescued_at: None, told: false, ping_sent: None };
    } else if !s.armed {
        s.armed = true;
        s.esc = None;
    }
    rescued
}

/// 验收用：堵住主线程 ms 毫秒（看门狗应在约 3.5 秒内退出进程）。只在环境变量 MARK_WATCHDOG_TEST=1 时生效。
pub fn block_main_for_test(ms: u32) -> bool {
    if std::env::var("MARK_WATCHDOG_TEST").as_deref() != Ok("1") {
        return false;
    }
    extern "C" fn sleep_on_main(ctx: *mut c_void) {
        std::thread::sleep(Duration::from_millis(ctx as u64));
    }
    on_main(sleep_on_main, ms as usize as *mut c_void);
    true
}

// ---- 起步：看门狗线程、本进程里看 Esc、NSH 界面代码 panic 时立刻救 ----

fn start() {
    std::thread::Builder::new().name("mark-watchdog".into()).spawn(watch).ok();
    watch_esc();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        previous(info);
        // NSH 的界面状态（RefCell）被并发或重入借用后可能已坏：层开着时不再指望它自己收拾
        let site = info.location().map(|l| l.file().to_owned()).unwrap_or_default();
        if site.contains("nsh-platform") {
            PANICKED.store(true, Ordering::SeqCst);
        }
    }));
}

fn watch() {
    loop {
        std::thread::sleep(TICK);
        let now = Instant::now();
        let mut exit_why: Option<&str> = None;
        let mut send_rescue = false;
        let mut send_ping = false;
        {
            let mut guard = state();
            let Some(s) = guard.as_mut() else { continue };
            if !s.armed {
                continue;
            }
            let stale = now.duration_since(s.beat) > STALE;
            let esc_stuck = s.esc.is_some_and(|t| now.duration_since(t) > ESC_GRACE);
            let panicked = PANICKED.load(Ordering::SeqCst);
            match (s.rescue_sent, s.rescued_at) {
                (None, _) if stale || esc_stuck || panicked => {
                    s.rescue_sent = Some(now);
                    send_rescue = true;
                    log(if panicked {
                        "界面代码 panic，收起拾取层"
                    } else if esc_stuck {
                        "按了 Esc 拾取层仍在，收起"
                    } else {
                        "界面停摆，收起拾取层"
                    });
                }
                (Some(sent), None) => {
                    if RESCUE_DONE.swap(false, Ordering::SeqCst) {
                        s.rescued_at = Some(now);
                    } else if now.duration_since(sent) > MAIN_TIMEOUT {
                        exit_why = Some("主线程没接收起拾取层的活");
                    }
                }
                (Some(_), Some(at)) => {
                    // 救过：界面在那之后报过就好（beat 会告诉它），否则停摆没好，退出
                    if PANICKED.load(Ordering::SeqCst) && now.duration_since(at) > MAIN_TIMEOUT {
                        exit_why = Some("界面代码 panic 后状态不可信");
                    } else if s.beat <= at && now.duration_since(at) > AFTER_RESCUE {
                        exit_why = Some("收起拾取层后界面仍不回应");
                    }
                }
                _ => {}
            }
            // 层开着时问主队列还活着没有
            if exit_why.is_none() {
                match s.ping_sent {
                    Some(sent) if PONG_SEQ.load(Ordering::SeqCst) < PING_SEQ.load(Ordering::SeqCst) => {
                        if now.duration_since(sent) > MAIN_STUCK {
                            exit_why = Some("主线程卡住");
                        }
                    }
                    Some(sent) if now.duration_since(sent) < MAIN_PING => {}
                    _ => {
                        s.ping_sent = Some(now);
                        send_ping = true;
                    }
                }
            }
        }
        if let Some(why) = exit_why {
            quit(why);
        }
        if send_rescue {
            on_main(rescue_on_main, std::ptr::null_mut());
        }
        if send_ping {
            PING_SEQ.fetch_add(1, Ordering::SeqCst);
            on_main(pong_on_main, std::ptr::null_mut());
        }
    }
}

// ---- 主队列 ----

unsafe extern "C" {
    static _dispatch_main_q: u8;
    fn dispatch_async_f(queue: *const u8, context: *mut c_void, work: extern "C" fn(*mut c_void));
    fn _exit(code: i32) -> !;
}

fn on_main(work: extern "C" fn(*mut c_void), ctx: *mut c_void) {
    unsafe { dispatch_async_f(std::ptr::addr_of!(_dispatch_main_q), ctx, work) };
}

extern "C" fn pong_on_main(_: *mut c_void) {
    PONG_SEQ.store(PING_SEQ.load(Ordering::SeqCst), Ordering::SeqCst);
}

/// 主线程上：本进程里盖住一块屏八成以上的窗口（拾取层、拖动影子层）不再接鼠标并收起；把手、面板这些小窗口不动。
extern "C" fn rescue_on_main(_: *mut c_void) {
    if let Some(mtm) = MainThreadMarker::new() {
        for window in NSApplication::sharedApplication(mtm).windows().iter() {
            let Some(screen) = window.screen() else { continue };
            let (w, s) = (window.frame().size, screen.frame().size);
            if window.isVisible() && w.width * w.height >= s.width * s.height * 0.8 {
                window.setIgnoresMouseEvents(true);
                window.orderOut(None);
            }
        }
    }
    RESCUE_DONE.store(true, Ordering::SeqCst);
}

// ---- Esc：拾取层是键盘窗口时按键先到本进程（主线程活着就看得到）；已有输入监控授权时另开线程看全局 ----

fn watch_esc() {
    extern "C" fn install(_: *mut c_void) {
        let block = RcBlock::new(|event: std::ptr::NonNull<NSEvent>| -> *mut NSEvent {
            let e = unsafe { event.as_ref() };
            if e.r#type() == NSEventType::KeyDown && e.keyCode() == ESC {
                pressed_esc();
            }
            event.as_ptr()
        });
        let monitor = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &block) };
        std::mem::forget(monitor); // 跟进程一样长
    }
    on_main(install, std::ptr::null_mut());
    if unsafe { CGPreflightListenEventAccess() } {
        std::thread::Builder::new().name("mark-esc".into()).spawn(tap_esc).ok();
    }
}

fn pressed_esc() {
    if let Some(s) = state().as_mut()
        && s.armed
    {
        s.esc = Some(Instant::now());
    }
}

unsafe extern "C" {
    fn CGPreflightListenEventAccess() -> bool;
    fn CGEventTapCreate(tap: u32, place: u32, options: u32, mask: u64, callback: TapCallback, info: *mut c_void) -> *mut c_void;
    fn CGEventTapEnable(tap: *mut c_void, enable: bool);
    fn CGEventGetIntegerValueField(event: *mut c_void, field: u32) -> i64;
    fn CFMachPortCreateRunLoopSource(allocator: *const c_void, port: *mut c_void, order: isize) -> *mut c_void;
    fn CFRunLoopGetCurrent() -> *mut c_void;
    fn CFRunLoopAddSource(run_loop: *mut c_void, source: *mut c_void, mode: *const c_void);
    fn CFRunLoopRun();
    static kCFRunLoopCommonModes: *const c_void;
}
type TapCallback = extern "C" fn(*mut c_void, u32, *mut c_void, *mut c_void) -> *mut c_void;
static TAP: AtomicU64 = AtomicU64::new(0);

/// 只听不改的全局键盘监听（会话级）：只在已经有输入监控授权时开（不会弹授权框）。主线程卡住时也看得到 Esc。
fn tap_esc() {
    extern "C" fn on_event(_: *mut c_void, kind: u32, event: *mut c_void, _: *mut c_void) -> *mut c_void {
        const KEY_DOWN: u32 = 10;
        const KEYCODE_FIELD: u32 = 9;
        if kind == 0xFFFF_FFFE || kind == 0xFFFF_FFFF {
            // 系统因超时或用户输入关了监听：重新打开
            unsafe { CGEventTapEnable(TAP.load(Ordering::SeqCst) as *mut c_void, true) };
        } else if kind == KEY_DOWN && unsafe { CGEventGetIntegerValueField(event, KEYCODE_FIELD) } == i64::from(ESC) {
            pressed_esc();
        }
        event
    }
    const SESSION: u32 = 1;
    const HEAD: u32 = 0;
    const LISTEN_ONLY: u32 = 1;
    unsafe {
        let tap = CGEventTapCreate(SESSION, HEAD, LISTEN_ONLY, 1 << 10, on_event, std::ptr::null_mut());
        if tap.is_null() {
            return;
        }
        TAP.store(tap as u64, Ordering::SeqCst);
        let source = CFMachPortCreateRunLoopSource(std::ptr::null(), tap, 0);
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
        CGEventTapEnable(tap, true);
        CFRunLoopRun();
    }
}

// ---- 退出 ----

/// 记一笔日志并立刻退出（不跑退出回调：界面可能已坏）。正式的 Mark 请系统稍后重开它，验收包不重开。
fn quit(why: &str) -> ! {
    log(&format!("{why}，退出进程"));
    let bundle = objc2_foundation::NSBundle::mainBundle().bundleIdentifier().map(|b| b.to_string());
    if bundle.as_deref() == Some("dev.stem.mark") {
        let _ = std::process::Command::new("/bin/sh").args(["-c", "sleep 1; /usr/bin/open -b dev.stem.mark"]).spawn();
    }
    unsafe { _exit(70) }
}

/// 写进 NSH 的应用日志（~/Library/Application Support/<包名>/logs/app.log），同时打到标准错误。
fn log(what: &str) {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let line = format!("{ms} WARN  mark-os watchdog: {what}\n");
    eprint!("{line}");
    let Some(bundle) = objc2_foundation::NSBundle::mainBundle().bundleIdentifier() else { return };
    let Some(home) = std::env::var_os("HOME") else { return };
    let path = std::path::Path::new(&home).join("Library/Application Support").join(bundle.to_string()).join("logs/app.log");
    if let Ok(mut f) = std::fs::OpenOptions::new().append(true).open(path) {
        use std::io::Write;
        let _ = f.write_all(line.as_bytes());
    }
}
