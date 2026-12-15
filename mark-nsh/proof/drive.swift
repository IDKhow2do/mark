// [INPUT]: 依赖 CoreGraphics 的事件与窗口列表、AppKit 的前台应用与图片读取；环境变量 FX_PID（夹具）与 PROBE_PID（验收用的 Mark）。
// [OUTPUT]: 命令行 drive <命令>…：check | bounds | front | focus x y | move x y | click x y | dclick x y（双击）| scroll x y dy [alt]（滚轮，正为往上，可带 ⌥）| shiftclick x y | drag x1 y1 x2 y2 |
//           cmddrag x1 y1 x2 y2（按着 ⌘ 拖）| down x y / dragto x y / up x y（分步拖，中间可截帧）| release x y（中止后松开）| ctrl down|up（单独按住 ⌃）|
//           frames x y w h 张数 前缀（连拍一块，只画夹具与验收用的 Mark 的窗口，别的应用一律不进图）| overlay（只读：拾取层在不在）|
//           key hang / hangshort / block（⌃⌥⇧H / ⌃⌥⇧G / ⌃⌥⇧J：看门狗验收）/ a |
//           type 文字 | key esc|return|shiftreturn|cmdz（没有 ⌘V：粘贴会带上用户剪贴板的内容） | wait ms | inspect 图片.png |
//           compare 图a.png 图b.png（缩小后逐点比，平均差多少）| pixel 图.png x y（一点的 sRGB 颜色）|
//           ax（列出验收用的 Mark 的界面元素）| press 标识 | hoverid 标识 | user（用户有没有在动）。每条命令一行输出，DRIVE abort 即中止。
// [POS]: proof/ 的受保护输入驱动。合成的键鼠只送给自己的夹具和验收用的 Mark：每个事件前检查屏幕没锁、
//        前台应用是二者之一（focus 例外：它只点夹具自己的窗口把它叫到前台），鼠标落点上最上面的非系统窗口属于二者之一，
//        用户自己的 Mark 不在拾取中、不在落点上，且上一个合成事件之后没有真人的键鼠（HID 空闲时间）。任一条不满足就中止，
//        不发事件；中止前松开按着的鼠标键。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import Cocoa
import CoreGraphics
import IOKit
import ScreenCaptureKit

let env = ProcessInfo.processInfo.environment
let fx = Int32(env["FX_PID"] ?? "") ?? -1
let probe = Int32(env["PROBE_PID"] ?? "") ?? -1
let ours: Set<Int32> = [fx, probe]
let system: Set<String> = ["Window Server", "Dock", "WindowManager", "Notification Center", "Control Center", "SystemUIServer", "Bob"]

// 按着的鼠标键与 ⌃：中止时先松开（mouseUp 送回按下时那扇窗，也就是夹具或验收用的 Mark），不留按住的键
var held: CGPoint?
var ctrlHeld = false
func fail(_ why: String) -> Never {
  if let p = held {
    let e = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)!
    e.post(tap: .cghidEventTap)
  }
  if ctrlHeld {
    let e = CGEvent(keyboardEventSource: nil, virtualKey: 59, keyDown: false)!
    e.flags = []
    e.post(tap: .cghidEventTap)
  }
  print("DRIVE abort:", why)
  exit(2)
}

// 用户一动就停：系统的 HID 空闲时间比「离上一个合成事件」还短，说明之后有真人的键鼠。
// 上一个合成事件的时刻记在文件里，跨多次 drive 调用；run.mjs 开跑前删掉它
let lastPostFile = "/tmp/mark-proof/last-post"
var lastPost: Double? = (try? String(contentsOfFile: lastPostFile, encoding: .utf8)).flatMap { Double($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
func hidIdle() -> Double {
  let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOHIDSystem"))
  defer { IOObjectRelease(service) }
  guard let v = IORegistryEntryCreateCFProperty(service, "HIDIdleTime" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? NSNumber
  else { return .infinity }
  return v.doubleValue / 1e9
}
func userQuiet() {
  guard let last = lastPost else { return }
  let since = Date().timeIntervalSince1970 - last
  if hidIdle() + 0.05 < since { fail("user input") }
}
func posted() {
  lastPost = Date().timeIntervalSince1970
  try? String(lastPost!).write(toFile: lastPostFile, atomically: true, encoding: .utf8)
}

func windows() -> [[String: Any]] {
  CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
}
func bounds(_ w: [String: Any]) -> CGRect {
  let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
  return CGRect(dictionaryRepresentation: b as CFDictionary) ?? .zero
}
let screen = NSScreen.screens[0].frame

func unlocked() {
  let d = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
  if (d["CGSSessionScreenIsLocked"] as? Bool) == true { fail("屏幕锁着") }
}
func guardFront(_ needFront: Bool = true) {
  unlocked()
  let front = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
  if needFront && !ours.contains(front) { fail("前台不是夹具或探针（front=\(front)）") }
  // 用户自己的 Mark：不能在拾取中（有盖满整屏的窗）
  for w in windows() {
    let pid = w[kCGWindowOwnerPID as String] as? Int32 ?? 0
    let owner = w[kCGWindowOwnerName as String] as? String ?? ""
    if owner.contains("Mark") && !ours.contains(pid) && bounds(w).width >= screen.width - 1 {
      fail("用户的 Mark 正在拾取")
    }
  }
}
func guardPoint(_ p: CGPoint, needFront: Bool = true) {
  guardFront(needFront)
  for w in windows() {
    let pid = w[kCGWindowOwnerPID as String] as? Int32 ?? 0
    let owner = w[kCGWindowOwnerName as String] as? String ?? ""
    let r = bounds(w)
    guard r.contains(p) else { continue }
    if ours.contains(pid) { return }
    if owner.contains("Mark") { fail("落点 \(p) 在用户的 Mark 窗口上") }
    if system.contains(owner) { continue }
    fail("落点 \(p) 最上面是别人的窗口：\(owner)")
  }
  fail("落点 \(p) 没有窗口")
}

let source = CGEventSource(stateID: .hidSystemState)
func mouse(_ type: CGEventType, _ p: CGPoint, flags: CGEventFlags = []) {
  userQuiet()
  let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .left)!
  e.flags = flags
  e.post(tap: .cghidEventTap)
  posted()
  if type == .leftMouseDown || type == .leftMouseDragged { held = p }
  if type == .leftMouseUp { held = nil }
}
func pause(_ ms: Int) { usleep(useconds_t(ms * 1000)) }
func key(_ code: CGKeyCode, flags: CGEventFlags = []) {
  guardFront()
  userQuiet()
  for down in [true, false] {
    let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)!
    e.flags = flags
    e.post(tap: .cghidEventTap)
    posted()
    pause(30)
  }
}
func type(_ text: String) {
  for ch in text {
    guardFront()
    userQuiet()
    let units = Array(String(ch).utf16)
    for down in [true, false] {
      // 键码取 F20（输入法不接），字符由 Unicode 串给出，不经过拼音输入法组字
      let e = CGEvent(keyboardEventSource: source, virtualKey: 0x5A, keyDown: down)!
      e.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
      e.post(tap: .cghidEventTap)
      posted()
      pause(25)
    }
  }
}

// 只读：验收用的 Mark 的辅助功能树（只查 PROBE_PID 这个进程）
func attr(_ e: AXUIElement, _ name: String) -> AnyObject? {
  var v: AnyObject?
  return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}
func frameOf(_ e: AXUIElement) -> CGRect? {
  guard let p = attr(e, kAXPositionAttribute), let s = attr(e, kAXSizeAttribute) else { return nil }
  var pt = CGPoint.zero, sz = CGSize.zero
  AXValueGetValue(p as! AXValue, .cgPoint, &pt)
  AXValueGetValue(s as! AXValue, .cgSize, &sz)
  return CGRect(origin: pt, size: sz)
}
func probeElements() -> [(id: String, label: String, role: String, frame: CGRect)] {
  if probe < 0 { fail("没有 PROBE_PID") }
  let app = AXUIElementCreateApplication(probe)
  AXUIElementSetMessagingTimeout(app, 0.5)
  var out: [(String, String, String, CGRect)] = []
  var queue: [AXUIElement] = (attr(app, kAXWindowsAttribute) as? [AXUIElement]) ?? []
  var seen = 0
  while !queue.isEmpty && seen < 4000 {
    let e = queue.removeFirst(); seen += 1
    let id = attr(e, kAXIdentifierAttribute) as? String ?? ""
    let label = (attr(e, kAXDescriptionAttribute) as? String) ?? (attr(e, kAXTitleAttribute) as? String) ?? (attr(e, kAXValueAttribute) as? String) ?? ""
    let role = attr(e, kAXRoleAttribute) as? String ?? ""
    if let f = frameOf(e), !(id.isEmpty && label.isEmpty) { out.append((id, label, role, f)) }
    queue.append(contentsOf: (attr(e, kAXChildrenAttribute) as? [AXUIElement]) ?? [])
  }
  return out
}

// 连拍：只把夹具与验收用的 Mark 的窗口画进图（过滤器只包含这两个进程），用户的应用、桌面一律不进图
func frames(_ r: CGRect, _ count: Int, _ prefix: String) {
  let sem = DispatchSemaphore(value: 0)
  var content: SCShareableContent?
  SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { c, _ in
    content = c
    sem.signal()
  }
  sem.wait()
  guard let content, let display = content.displays.first(where: { $0.frame.contains(CGPoint(x: r.midX, y: r.midY)) }) ?? content.displays.first
  else { fail("读不到屏幕") }
  let apps = content.applications.filter { ours.contains($0.processID) }
  let filter = SCContentFilter(display: display, including: apps, exceptingWindows: [])
  let scale = CGFloat(filter.pointPixelScale)
  let cfg = SCStreamConfiguration()
  cfg.sourceRect = CGRect(x: r.minX - display.frame.minX, y: r.minY - display.frame.minY, width: r.width, height: r.height)
  cfg.width = Int(r.width * scale)
  cfg.height = Int(r.height * scale)
  cfg.showsCursor = false
  let start = Date()
  for i in 0..<count {
    userQuiet()
    var image: CGImage?
    SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) { img, _ in
      image = img
      sem.signal()
    }
    sem.wait()
    guard let image else { fail("截不到第 \(i) 帧") }
    let url = URL(fileURLWithPath: String(format: "%@-%02d.png", prefix, i)) as CFURL
    guard let out = CGImageDestinationCreateWithURL(url, "public.png" as CFString, 1, nil) else { fail("写不了图") }
    CGImageDestinationAddImage(out, image, nil)
    CGImageDestinationFinalize(out)
    print(String(format: "DRIVE frame %d %.0fms", i, Date().timeIntervalSince(start) * 1000))
  }
}

var args = Array(CommandLine.arguments.dropFirst())
func num() -> CGFloat { CGFloat(Double(args.removeFirst())!) }
while !args.isEmpty {
  let cmd = args.removeFirst()
  switch cmd {
  case "move":
    let p = CGPoint(x: num(), y: num())
    guardPoint(p)
    mouse(.mouseMoved, p)
  case "focus":
    // 点一下夹具自己的窗口让它成为前台（系统不让它自己激活）。落点必须在夹具窗口上
    let p = CGPoint(x: num(), y: num())
    guardPoint(p, needFront: false)
    for w in windows() where bounds(w).contains(p) {
      let pid = w[kCGWindowOwnerPID as String] as? Int32 ?? 0
      let owner = w[kCGWindowOwnerName as String] as? String ?? ""
      if system.contains(owner) { continue }
      if pid != fx { fail("focus 只能点夹具") }
      break
    }
    mouse(.mouseMoved, p); pause(120)
    mouse(.leftMouseDown, p); pause(60)
    mouse(.leftMouseUp, p)
  case "click":
    let p = CGPoint(x: num(), y: num())
    guardPoint(p)
    mouse(.mouseMoved, p); pause(120)
    mouse(.leftMouseDown, p); pause(60)
    mouse(.leftMouseUp, p)
  case "dclick":
    // 双击（钉图双击关掉）：第二下带 clickState 2
    let p = CGPoint(x: num(), y: num())
    guardPoint(p)
    mouse(.mouseMoved, p); pause(120)
    for n in 1...2 {
      for type in [CGEventType.leftMouseDown, .leftMouseUp] {
        userQuiet()
        let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .left)!
        e.setIntegerValueField(.mouseEventClickState, value: Int64(n))
        e.post(tap: .cghidEventTap)
        posted()
        pause(40)
      }
    }
  case "scroll":
    // 在 x y 处滚 dy 像素（正为往上滚），可带 alt（⌥ 加滚轮）；分 6 下送，像触控板
    let p = CGPoint(x: num(), y: num())
    let dy = Int32(num())
    let alt = args.first == "alt"
    if alt { args.removeFirst() }
    guardPoint(p)
    mouse(.mouseMoved, p); pause(120)
    for _ in 0..<6 {
      guardPoint(p)
      userQuiet()
      let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 1, wheel1: dy / 6, wheel2: 0, wheel3: 0)!
      e.location = p
      e.flags = alt ? .maskAlternate : []
      e.post(tap: .cghidEventTap)
      posted()
      pause(30)
    }
  case "shiftclick":
    // 按着 ⇧ 单击（合成一条）
    let p = CGPoint(x: num(), y: num())
    guardPoint(p)
    mouse(.mouseMoved, p); pause(120)
    mouse(.leftMouseDown, p, flags: .maskShift); pause(60)
    mouse(.leftMouseUp, p, flags: .maskShift)
  case "cmddrag":
    // 按着 ⌘ 拖（把它挪到这里）
    let a = CGPoint(x: num(), y: num()), b = CGPoint(x: num(), y: num())
    guardPoint(a); guardPoint(b)
    mouse(.mouseMoved, a); pause(150)
    mouse(.leftMouseDown, a, flags: .maskCommand); pause(60)
    for i in 1...20 {
      let t = CGFloat(i) / 20
      let p = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
      guardPoint(p)
      mouse(.leftMouseDragged, p, flags: .maskCommand); pause(16)
    }
    mouse(.leftMouseUp, b, flags: .maskCommand)
  case "down":
    let p = CGPoint(x: num(), y: num())
    guardPoint(p)
    mouse(.mouseMoved, p); pause(120)
    mouse(.leftMouseDown, p)
  case "dragto":
    let p = CGPoint(x: num(), y: num())
    guardPoint(p)
    mouse(.leftMouseDragged, p)
  case "up":
    let p = CGPoint(x: num(), y: num())
    mouse(.leftMouseUp, p)
  case "release":
    // 收尾：分步拖到一半中止时松开自己按下的键（不看用户在不在动：只是把按下的那一下收回，松开送回按下时那扇窗）
    let p = CGPoint(x: num(), y: num())
    let e = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)!
    e.post(tap: .cghidEventTap)
  case "ctrl":
    // 单独按住 / 松开 ⌃（按住说话）。前台必须是夹具或验收用的 Mark：键落在它们身上
    let down = args.removeFirst() == "down"
    guardFront()
    userQuiet()
    ctrlHeld = down
    let e = CGEvent(keyboardEventSource: source, virtualKey: 59, keyDown: down)!
    e.flags = down ? .maskControl : []
    e.post(tap: .cghidEventTap)
    posted()
  case "frames":
    let r = CGRect(x: num(), y: num(), width: num(), height: num())
    let n = Int(num())
    frames(r, n, args.removeFirst())
  case "drag":
    let a = CGPoint(x: num(), y: num()), b = CGPoint(x: num(), y: num())
    guardPoint(a); guardPoint(b)
    mouse(.mouseMoved, a); pause(150)
    mouse(.leftMouseDown, a); pause(60)
    for i in 1...20 {
      let t = CGFloat(i) / 20
      let p = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
      guardPoint(p)
      mouse(.leftMouseDragged, p); pause(16)
    }
    mouse(.leftMouseUp, b)
  case "type": type(args.removeFirst())
  case "key":
    switch args.removeFirst() {
    case "esc": key(53)
    case "return": key(36)
    case "shiftreturn": key(36, flags: .maskShift)
    case "cmdz": key(6, flags: .maskCommand)
    case "hang": key(4, flags: [.maskControl, .maskAlternate, .maskShift]) // ⌃⌥⇧H：验收用的 Mark 让界面线程忙
    case "block": key(38, flags: [.maskControl, .maskAlternate, .maskShift]) // ⌃⌥⇧J：验收用的 Mark 堵住主线程
    case "hangshort": key(5, flags: [.maskControl, .maskAlternate, .maskShift]) // ⌃⌥⇧G：验收用的 Mark 让界面线程忙一会儿
    case "a": key(0)
    default: fail("未知按键")
    }
  case "wait":
    // 等的时候也看着：用户一动就停
    var left = Int(num())
    while left > 0 {
      pause(min(left, 50))
      left -= 50
      userQuiet()
    }
  case "user":
    // 只读：用户有没有在动键鼠（比上一个合成事件晚的真人输入）
    userQuiet()
    print("DRIVE user quiet idle=\(String(format: "%.1f", hidIdle()))")
  case "overlay":
    // 只读：验收用的 Mark 有没有盖住一块屏八成以上的窗口（拾取层）
    let up = windows().contains { w in
      let pid = w[kCGWindowOwnerPID as String] as? Int32 ?? 0
      let r = bounds(w)
      return pid == probe && r.width * r.height >= screen.width * screen.height * 0.8
    }
    print("DRIVE overlay", up ? "up" : "down")
  case "ax":
    // 列出验收用的 Mark 的界面元素：标识、名字、角色、中心点（只读）
    for e in probeElements() {
      print("DRIVE ax", e.id.isEmpty ? "-" : e.id, Int(e.frame.midX), Int(e.frame.midY), Int(e.frame.width), Int(e.frame.height), e.role, e.label.replacingOccurrences(of: "\n", with: " "))
    }
  case "press":
    // 点验收用的 Mark 里标识（或名字）为 X 的元素的中心
    let want = args.removeFirst()
    guard let e = probeElements().first(where: { $0.id == want }) ?? probeElements().first(where: { $0.label == want }) else { fail("找不到 \(want)") }
    let p = CGPoint(x: e.frame.midX, y: e.frame.midY)
    guardPoint(p)
    mouse(.mouseMoved, p); pause(120)
    mouse(.leftMouseDown, p); pause(60)
    mouse(.leftMouseUp, p)
  case "hoverid":
    // 指针移到验收用的 Mark 里标识为 X 的元素上（不点）
    let want = args.removeFirst()
    guard let e = probeElements().first(where: { $0.id == want }) ?? probeElements().first(where: { $0.label == want }) else { fail("找不到 \(want)") }
    // 像人一样从左边 24pt 处滑过去（一次瞬移只有一个移动事件，进入与悬停不一定触发）；每一步都核对落点
    let p = CGPoint(x: e.frame.midX, y: e.frame.midY)
    for i in 0...8 {
      let q = CGPoint(x: p.x - 24 + 3 * CGFloat(i), y: p.y)
      guardPoint(q)
      mouse(.mouseMoved, q); pause(16)
    }
  case "front":
    let f = NSWorkspace.shared.frontmostApplication
    print("DRIVE front", f?.processIdentifier ?? -1, f?.localizedName ?? "")
  case "check":
    // 能不能开始：没锁屏、用户的 Mark 没在拾取。只读，不发事件
    guardFront(false)
    for w in windows() {
      let owner = w[kCGWindowOwnerName as String] as? String ?? ""
      let pid = w[kCGWindowOwnerPID as String] as? Int32 ?? 0
      if owner.contains("Mark") && !ours.contains(pid) { print("DRIVE userMark", pid, bounds(w)) }
    }
  case "bounds":
    // 夹具窗口的位置（全局 pt，左上为原点）
    for w in windows() where (w[kCGWindowOwnerPID as String] as? Int32) == fx && (w[kCGWindowLayer as String] as? Int) == 0 {
      let r = bounds(w)
      print("DRIVE bounds \(Int(r.minX)) \(Int(r.minY)) \(Int(r.width)) \(Int(r.height))")
      break
    }
  case "inspect":
    // 图片里夹具的青色、朱红框、白字各占多少（只读）
    let path = args.removeFirst()
    guard let image = NSImage(contentsOfFile: path), let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { fail("读不了 \(path)") }
    let (w, h) = (cg.width, cg.height)
    var px = [UInt8](repeating: 0, count: w * h * 4)
    let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
    var teal = 0, red = 0, white = 0
    for i in stride(from: 0, to: px.count, by: 4) {
      let (r, g, b) = (Int(px[i]), Int(px[i + 1]), Int(px[i + 2]))
      if r < 70 && g > 110 && b > 110 && abs(g - b) < 40 { teal += 1 }
      if r > 170 && g < 110 && b < 90 && r - g > 90 { red += 1 }
      if r > 235 && g > 235 && b > 235 { white += 1 }
    }
    let n = Double(w * h)
    print(String(format: "DRIVE inspect %d %d teal=%.3f red=%d white=%.3f", w, h, Double(teal) / n, red, Double(white) / n))
  case "pixel":
    // 图上一点的颜色，换成 sRGB（只读）：核对导出的图与屏上颜色一致
    let path = args.removeFirst()
    let (x, y) = (Int(num()), Int(num()))
    guard let image = NSImage(contentsOfFile: path), let data = image.tiffRepresentation, let rep = NSBitmapImageRep(data: data),
      let c = rep.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)
    else { fail("读不了 \(path)") }
    print("DRIVE pixel r=\(Int((c.redComponent * 255).rounded())) g=\(Int((c.greenComponent * 255).rounded())) b=\(Int((c.blueComponent * 255).rounded()))")
  case "compare":
    // 两张图缩到 24×24 后逐点比，平均每通道差多少（0–255，只读）：判断冻结的截图是不是屏上那块
    func thumb(_ path: String) -> [UInt8] {
      guard let image = NSImage(contentsOfFile: path), let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { fail("读不了 \(path)") }
      var px = [UInt8](repeating: 0, count: 24 * 24 * 4)
      let ctx = CGContext(data: &px, width: 24, height: 24, bitsPerComponent: 8, bytesPerRow: 24 * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
      ctx.interpolationQuality = .medium
      ctx.draw(cg, in: CGRect(x: 0, y: 0, width: 24, height: 24))
      return px
    }
    let (a, b) = (thumb(args.removeFirst()), thumb(args.removeFirst()))
    var diff = 0, count = 0
    for i in stride(from: 0, to: a.count, by: 4) {
      for c in 0..<3 { diff += abs(Int(a[i + c]) - Int(b[i + c])); count += 1 }
    }
    print(String(format: "DRIVE compare diff=%.1f", Double(diff) / Double(count)))
  default: fail("未知命令 \(cmd)")
  }
  pause(80)
}
print("DRIVE ok")
