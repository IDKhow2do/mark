// [INPUT]: 依赖 Speech 的 SFSpeechRecognizer（只用本机识别）、AVFAudio 的 AVAudioEngine（麦克风）、AVFoundation 的麦克风授权，
//          CoreGraphics 的事件源状态（按键与修饰键，不需要授权）。类经 objc2 运行时按名字取，不另加绑定 crate。
// [OUTPUT]: 提供 push_key（按住说话键 ⌃ 或 fn 的现状）、listen（开始听）、heard（听到的字与音量）、stop_listening（停下并取最终的字），
//           microphone_status / speech_status（只查不弹）与 ask_microphone / ask_speech（没定时弹系统框，定过了返回 false）。
// [POS]: 在 mac 中负责「按住说话」。一次至多一段在听；识别只在本机做（requiresOnDeviceRecognition），声音不出这台 Mac。
//        先试 zh-CN，本机不支持再用 en-US。授权没定时在这里请求（系统弹框），拒绝了给一句去哪开的话。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2_foundation::{NSBundle, NSError, NSString};

use crate::types::{Heard, PushKey, TalkKey};
use crate::{Error, Result};

#[link(name = "Speech", kind = "framework")]
unsafe extern "C" {}
#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {}

unsafe extern "C" {
    fn CGEventSourceFlagsState(state: i32) -> u64;
    fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
}

// ============================================================================
//  按住说话键：⌃ 或 fn 单独按着（不和别的键组合）
// ============================================================================

const COMBINED: i32 = 0; // kCGEventSourceStateCombinedSessionState：真人与合成的键鼠都算
const KEY_DOWN: u32 = 10; // kCGEventKeyDown
const FLAGS_CHANGED: u32 = 12; // kCGEventFlagsChanged
const CONTROL: u64 = 0x0004_0000; // kCGEventFlagMaskControl
const FN: u64 = 0x0080_0000; // kCGEventFlagMaskSecondaryFn
// ⇧ ⌃ ⌥ ⌘ 与 Fn：除选定的键外有一个按着就是组合键，不算按住说话
const MODIFIERS: u64 = 0x0002_0000 | CONTROL | 0x0008_0000 | 0x0010_0000 | FN;

/// 选定的键（默认 ⌃）是不是单独按着。按下之后又按过别的键（⌃A、方向键之类）就不算单独。
pub fn push_key(key: TalkKey) -> PushKey {
    let mask = match key {
        TalkKey::Control => CONTROL,
        TalkKey::Fn => FN,
    };
    let flags = unsafe { CGEventSourceFlagsState(COMBINED) } & MODIFIERS;
    let since_flags = unsafe { CGEventSourceSecondsSinceLastEventType(COMBINED, FLAGS_CHANGED) };
    let since_key = unsafe { CGEventSourceSecondsSinceLastEventType(COMBINED, KEY_DOWN) };
    let held = flags & mask != 0;
    PushKey { held, alone: held && flags == mask && since_key > since_flags }
}

// ============================================================================
//  一段在听：引擎、请求、识别任务，与回调写进来的字和音量
// ============================================================================

struct Shared {
    text: Mutex<String>,
    level: AtomicU32, // f32 的位：最近一块声音的响度 0–1
    done: AtomicBool,
    error: Mutex<Option<String>>,
}

struct Session {
    engine: Retained<AnyObject>,
    request: Retained<AnyObject>,
    task: Retained<AnyObject>,
    shared: Arc<Shared>,
    lang: String,
}
// 只在持锁时碰这些对象；AVAudioEngine 与识别任务可以跨线程调用
unsafe impl Send for Session {}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);
const WAIT: Duration = Duration::from_secs(30); // 等用户在系统弹框里点授权
const FINAL: Duration = Duration::from_millis(1500); // 停下后等最终结果

// 链接器可能丢掉没用到符号的框架：找不到类时按路径载入一次再找
fn class(name: &std::ffi::CStr) -> Result<&'static AnyClass> {
    if let Some(c) = AnyClass::get(name) {
        return Ok(c);
    }
    for path in ["/System/Library/Frameworks/Speech.framework", "/System/Library/Frameworks/AVFoundation.framework"] {
        if let Some(b) = NSBundle::bundleWithPath(&NSString::from_str(path)) {
            unsafe { b.load() };
        }
    }
    AnyClass::get(name).ok_or_else(|| Error::new("这台 Mac 没有语音识别"))
}

// SFSpeechRecognizerAuthorizationStatus：0 未定、1 拒绝、2 受限、3 允许
/// 语音识别授权的现状，只查不弹。框架载不进来时当未定。
pub(super) fn speech_status() -> isize {
    class(c"SFSpeechRecognizer").map(|cls| unsafe { msg_send![cls, authorizationStatus] }).unwrap_or(0)
}

// AVAuthorizationStatus：0 未定、1 受限、2 拒绝、3 允许
/// 麦克风授权的现状，只查不弹。
pub(super) fn microphone_status() -> isize {
    let audio = NSString::from_str("soun"); // AVMediaTypeAudio
    class(c"AVCaptureDevice").map(|cls| unsafe { msg_send![cls, authorizationStatusForMediaType: &*audio] }).unwrap_or(0)
}

/// 还没定时弹系统的语音识别授权框，不等回答，返回 true；定过了（允许或拒绝）返回 false，由调用方打开系统设置。
pub(super) fn ask_speech() -> bool {
    if speech_status() != 0 {
        return false;
    }
    let Ok(cls) = class(c"SFSpeechRecognizer") else { return false };
    let block = RcBlock::new(|_: isize| {});
    let _: () = unsafe { msg_send![cls, requestAuthorization: &*block] };
    true
}

/// 还没定时弹系统的麦克风授权框，不等回答，返回 true；定过了返回 false。
pub(super) fn ask_microphone() -> bool {
    if microphone_status() != 0 {
        return false;
    }
    let Ok(cls) = class(c"AVCaptureDevice") else { return false };
    let audio = NSString::from_str("soun");
    let block = RcBlock::new(|_: Bool| {});
    let _: () = unsafe { msg_send![cls, requestAccessForMediaType: &*audio, completionHandler: &*block] };
    true
}

fn speech_allowed() -> Result<()> {
    let cls = class(c"SFSpeechRecognizer")?;
    let mut status: isize = unsafe { msg_send![cls, authorizationStatus] };
    if status == 0 {
        let (tx, rx) = mpsc::channel::<isize>();
        let block = RcBlock::new(move |s: isize| {
            let _ = tx.send(s);
        });
        let _: () = unsafe { msg_send![cls, requestAuthorization: &*block] };
        status = rx.recv_timeout(WAIT).unwrap_or(0);
    }
    if status == 3 { Ok(()) } else { Err(Error::new("没有语音识别授权：系统设置 › 隐私与安全性 › 语音识别")) }
}

fn microphone_allowed() -> Result<()> {
    let cls = class(c"AVCaptureDevice")?;
    let audio = NSString::from_str("soun"); // AVMediaTypeAudio
    let mut status: isize = unsafe { msg_send![cls, authorizationStatusForMediaType: &*audio] };
    if status == 0 {
        let (tx, rx) = mpsc::channel::<bool>();
        let block = RcBlock::new(move |granted: Bool| {
            let _ = tx.send(granted.as_bool());
        });
        let _: () = unsafe { msg_send![cls, requestAccessForMediaType: &*audio, completionHandler: &*block] };
        status = if rx.recv_timeout(WAIT).unwrap_or(false) { 3 } else { 2 };
    }
    if status == 3 { Ok(()) } else { Err(Error::new("没有麦克风授权：系统设置 › 隐私与安全性 › 麦克风")) }
}

/// 第一个本机能识别的语言的识别器（langs 按偏好排）。
fn recognizer(langs: &[String]) -> Result<(Retained<AnyObject>, String)> {
    let cls = class(c"SFSpeechRecognizer")?;
    let locale_cls = class(c"NSLocale")?;
    for lang in langs {
        let id = NSString::from_str(lang);
        let locale: Option<Retained<AnyObject>> = unsafe { msg_send![locale_cls, localeWithLocaleIdentifier: &*id] };
        let Some(locale) = locale else { continue };
        let blank: Allocated<AnyObject> = unsafe { msg_send![cls, alloc] };
        let made: Option<Retained<AnyObject>> = unsafe { msg_send![blank, initWithLocale: &*locale] };
        let Some(r) = made else { continue };
        let local: Bool = unsafe { msg_send![&*r, supportsOnDeviceRecognition] };
        let ready: Bool = unsafe { msg_send![&*r, isAvailable] };
        if local.as_bool() && ready.as_bool() {
            return Ok((r, lang.clone()));
        }
    }
    Err(Error::new("这台 Mac 还没有本机听写：系统设置 › 键盘 › 听写 里打开"))
}

// 一块声音的响度：均方根换成分贝，-50 dB 到 -10 dB 映射到 0–1
fn loudness(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let rms = (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt();
    let db = 20.0 * rms.max(1e-6).log10();
    ((db + 50.0) / 40.0).clamp(0.0, 1.0)
}

/// 开始听：要授权（没定时弹系统框）、本机识别、开麦克风。已经在听就先停掉旧的。返回用的语言。
pub(super) fn listen(langs: &[String]) -> Result<String> {
    cancel();
    speech_allowed()?;
    microphone_allowed()?;
    let (rec, lang) = recognizer(langs)?;
    let shared = Arc::new(Shared {
        text: Mutex::new(String::new()),
        level: AtomicU32::new(0),
        done: AtomicBool::new(false),
        error: Mutex::new(None),
    });

    // 识别请求：只在本机识别，边说边给中间结果
    let request: Retained<AnyObject> = unsafe { msg_send![class(c"SFSpeechAudioBufferRecognitionRequest")?, new] };
    let _: () = unsafe { msg_send![&*request, setRequiresOnDeviceRecognition: Bool::YES] };
    let _: () = unsafe { msg_send![&*request, setShouldReportPartialResults: Bool::YES] };
    // 回调放在自己的队列上：主线程忙着画界面时，停下等最终结果也不会互相等
    let queue: Retained<AnyObject> = unsafe { msg_send![class(c"NSOperationQueue")?, new] };
    let _: () = unsafe { msg_send![&*rec, setQueue: &*queue] };

    // 麦克风：每块声音交给识别请求，顺手量响度（波形用）
    let engine: Retained<AnyObject> = unsafe { msg_send![class(c"AVAudioEngine")?, new] };
    let input: Retained<AnyObject> = unsafe { msg_send![&*engine, inputNode] };
    let format: Retained<AnyObject> = unsafe { msg_send![&*input, outputFormatForBus: 0usize] };
    let feed = request.clone();
    let meter = shared.clone();
    let tap = RcBlock::new(move |buffer: *mut AnyObject, _when: *mut AnyObject| {
        let Some(buffer) = (unsafe { buffer.as_ref() }) else { return };
        let _: () = unsafe { msg_send![&*feed, appendAudioPCMBuffer: buffer] };
        let frames: u32 = unsafe { msg_send![buffer, frameLength] };
        let channels: *const *mut f32 = unsafe { msg_send![buffer, floatChannelData] };
        if !channels.is_null() && frames > 0 {
            let first = unsafe { *channels };
            if !first.is_null() {
                let samples = unsafe { std::slice::from_raw_parts(first, frames as usize) };
                meter.level.store(loudness(samples).to_bits(), Ordering::Relaxed);
            }
        }
    });
    let _: () = unsafe { msg_send![&*input, installTapOnBus: 0usize, bufferSize: 1024u32, format: &*format, block: &*tap] };

    // 识别任务：中间结果覆盖、最终结果收尾，出错记下一句
    let out = shared.clone();
    let handler = RcBlock::new(move |result: *mut AnyObject, error: *mut NSError| {
        if let Some(result) = unsafe { result.as_ref() } {
            let best: Retained<AnyObject> = unsafe { msg_send![result, bestTranscription] };
            let text: Retained<NSString> = unsafe { msg_send![&*best, formattedString] };
            *out.text.lock().unwrap() = text.to_string();
            let fin: Bool = unsafe { msg_send![result, isFinal] };
            if fin.as_bool() {
                out.done.store(true, Ordering::Release);
            }
        }
        if let Some(e) = unsafe { error.as_ref() } {
            *out.error.lock().unwrap() = Some(e.localizedDescription().to_string());
            out.done.store(true, Ordering::Release);
        }
    });
    let task: Retained<AnyObject> = unsafe { msg_send![&*rec, recognitionTaskWithRequest: &*request, resultHandler: &*handler] };

    let _: () = unsafe { msg_send![&*engine, prepare] };
    let mut err: *mut NSError = std::ptr::null_mut();
    let started: Bool = unsafe { msg_send![&*engine, startAndReturnError: &mut err] };
    if !started.as_bool() {
        let _: () = unsafe { msg_send![&*input, removeTapOnBus: 0usize] };
        let _: () = unsafe { msg_send![&*task, cancel] };
        let why = unsafe { err.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_default();
        return Err(Error::new(format!("麦克风打不开：{why}")));
    }
    *SESSION.lock().unwrap() = Some(Session { engine, request, task, shared, lang: lang.clone() });
    Ok(lang)
}

fn snapshot(s: &Shared, lang: &str) -> Heard {
    Heard {
        text: s.text.lock().unwrap().clone(),
        level: f32::from_bits(s.level.load(Ordering::Relaxed)) as f64,
        done: s.done.load(Ordering::Acquire),
        error: s.error.lock().unwrap().clone(),
        lang: lang.to_string(),
    }
}

/// 现在听到的字与响度。没在听时为空。
pub fn heard() -> Heard {
    match &*SESSION.lock().unwrap() {
        Some(s) => snapshot(&s.shared, &s.lang),
        None => Heard::default(),
    }
}

fn halt(s: &Session) {
    let input: Retained<AnyObject> = unsafe { msg_send![&*s.engine, inputNode] };
    let _: () = unsafe { msg_send![&*input, removeTapOnBus: 0usize] };
    let _: () = unsafe { msg_send![&*s.engine, stop] };
    let _: () = unsafe { msg_send![&*s.request, endAudio] };
}

/// 松开：关麦克风，等最终结果（至多 1.5 秒），返回听到的字。没在听时为空。
pub fn stop_listening() -> Heard {
    let Some(s) = SESSION.lock().unwrap().take() else { return Heard::default() };
    halt(&s);
    let until = std::time::Instant::now() + FINAL;
    while !s.shared.done.load(Ordering::Acquire) && std::time::Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
    let _: () = unsafe { msg_send![&*s.task, cancel] };
    let mut out = snapshot(&s.shared, &s.lang);
    out.done = true;
    out.level = 0.0;
    out
}

/// 不要结果地停掉（重新开始或放弃时）。
pub(super) fn cancel() {
    if let Some(s) = SESSION.lock().unwrap().take() {
        halt(&s);
        let _: () = unsafe { msg_send![&*s.task, cancel] };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loudness_maps_silence_to_zero_and_speech_up() {
        assert_eq!(loudness(&[]), 0.0);
        assert_eq!(loudness(&[0.0; 256]), 0.0);
        let speech: Vec<f32> = (0..256).map(|i| 0.1 * (i as f32 * 0.3).sin()).collect();
        let l = loudness(&speech);
        assert!(l > 0.3 && l < 1.0, "{l}");
        assert_eq!(loudness(&[1.0; 64]), 1.0);
    }

    #[test]
    fn push_key_reads_without_permission() {
        // 只读系统的修饰键状态：不要授权、不弹框；⌃ 与 fn 都一样
        for key in [TalkKey::Control, TalkKey::Fn] {
            let k = push_key(key);
            assert!(k.held || !k.alone);
        }
    }

    #[test]
    fn statuses_answer_without_prompting() {
        // 只查不弹：0–3 之一
        assert!((0..=3).contains(&microphone_status()));
        assert!((0..=3).contains(&speech_status()));
    }

    #[test]
    fn idle_heard_is_empty() {
        cancel();
        let h = heard();
        assert!(h.text.is_empty() && !h.done && h.error.is_none());
        assert!(stop_listening().text.is_empty());
    }

    // 本机识别一段合成的中文（say 生成，不开麦克风）。没授权时不请求（不弹框），只说一句跳过
    #[test]
    fn recognizes_a_spoken_file_on_device() {
        let cls = class(c"SFSpeechRecognizer").unwrap();
        let status: isize = unsafe { msg_send![cls, authorizationStatus] };
        if status != 3 {
            println!("跳过：测试进程没有语音识别授权（状态 {status}）");
            return;
        }
        let dir = std::env::temp_dir().join(format!("mark-speech-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("say.aiff");
        let ok = std::process::Command::new("say").args(["-v", "Tingting", "-o"]).arg(&file).arg("把按钮改成蓝色").status();
        if !ok.map(|s| s.success()).unwrap_or(false) {
            println!("跳过：没有中文语音");
            return;
        }
        let (rec, lang) = recognizer(&["zh-CN".into(), "en-US".into()]).expect("本机识别器");
        let url = objc2_foundation::NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
        let blank: Allocated<AnyObject> = unsafe { msg_send![class(c"SFSpeechURLRecognitionRequest").unwrap(), alloc] };
        let request: Retained<AnyObject> = unsafe { msg_send![blank, initWithURL: &*url] };
        let _: () = unsafe { msg_send![&*request, setRequiresOnDeviceRecognition: Bool::YES] };
        let queue: Retained<AnyObject> = unsafe { msg_send![class(c"NSOperationQueue").unwrap(), new] };
        let _: () = unsafe { msg_send![&*rec, setQueue: &*queue] };
        let (tx, rx) = mpsc::channel::<String>();
        let handler = RcBlock::new(move |result: *mut AnyObject, error: *mut NSError| {
            if let Some(r) = unsafe { result.as_ref() } {
                let fin: Bool = unsafe { msg_send![r, isFinal] };
                if fin.as_bool() {
                    let best: Retained<AnyObject> = unsafe { msg_send![r, bestTranscription] };
                    let text: Retained<NSString> = unsafe { msg_send![&*best, formattedString] };
                    let _ = tx.send(text.to_string());
                }
            } else if let Some(e) = unsafe { error.as_ref() } {
                let _ = tx.send(format!("ERR {}", e.localizedDescription()));
            }
        });
        let _task: Retained<AnyObject> = unsafe { msg_send![&*rec, recognitionTaskWithRequest: &*request, resultHandler: &*handler] };
        let text = rx.recv_timeout(Duration::from_secs(20)).expect("识别超时");
        let _ = std::fs::remove_dir_all(&dir);
        println!("识别（{lang}）：{text}");
        assert!(text.contains("按钮") && text.contains("蓝"), "{text}");
    }
}
