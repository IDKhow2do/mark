// [INPUT]: 依赖 AppKit。
// [OUTPUT]: 一次性的夹具应用：一扇青色窗口（白色大字、按钮、「慢识字」开关、紧挨着的「左键」「右键」、文本框、两行正文），标准输出打 FIXTURE 行：就绪与 pid、收到的每个按键、
//           标题变化（「慢识字」按一下标题加上「· 慢识字」，再按去掉）、收到 SIGUSR1 时的「改过了」（大字换成改后的字，窗口往右下挪 40×30：
//           验收拍改后图时，像 Agent 改完代码、窗口也被挪过）、
//           每半秒的前台应用与自己是不是键盘窗口。300 秒后自己退出。
// [POS]: proof/ 的被批注对象。证明按键没有漏给它、截图里是它而不是它后面的应用。run.mjs 编译、启动、用完即退。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import Cocoa

let FRAME = NSRect(x: 120, y: 140, width: 900, height: 600) // 左上角坐标系（全局 pt）
let TEAL = NSColor(srgbRed: 0, green: 0.62, blue: 0.62, alpha: 1)

let TITLE = "Mark 验收夹具"
let SLOW = " · 慢识字" // 标题带它时，验收用的 Mark 识这扇窗口的字故意慢一点（验收识字途中按 Esc）

let CHANGED = "FIXTURE 改后文字 67890"

final class Delegate: NSObject, NSApplicationDelegate {
  var window: NSWindow!
  var field: NSTextField!
  var label: NSTextField!
  var change: DispatchSourceSignal?
  func applicationDidFinishLaunching(_ n: Notification) {
    let screen = NSScreen.screens[0].frame
    let rect = NSRect(x: FRAME.minX, y: screen.height - FRAME.minY - FRAME.height, width: FRAME.width, height: FRAME.height)
    window = NSWindow(contentRect: rect, styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.title = TITLE
    window.setFrame(rect, display: true)
    let content = NSView(frame: NSRect(origin: .zero, size: rect.size))
    content.wantsLayer = true
    content.layer?.backgroundColor = TEAL.cgColor
    window.contentView = content
    let h = content.bounds.height
    label = NSTextField(labelWithString: "FIXTURE 夹具文字 12345")
    label.font = .systemFont(ofSize: 40, weight: .bold)
    label.textColor = .white
    label.frame = NSRect(x: 60, y: h - 140, width: 700, height: 56)
    content.addSubview(label)
    let button = NSButton(title: "夹具按钮", target: nil, action: nil)
    button.frame = NSRect(x: 60, y: h - 260, width: 200, height: 40)
    content.addSubview(button)
    let slow = NSButton(title: "慢识字", target: self, action: #selector(toggleSlow))
    slow.frame = NSRect(x: 300, y: h - 260, width: 120, height: 40)
    content.addSubview(slow)
    // 两个紧挨着的按钮（共用 x=540 这条竖边）：验收悬停高亮在共边上抖动时不来回换
    for (i, title) in ["左键", "右键"].enumerated() {
      let b = NSButton(title: title, target: nil, action: nil)
      b.isBordered = false
      b.wantsLayer = true
      b.layer?.backgroundColor = (i == 0 ? NSColor.white.withAlphaComponent(0.25) : NSColor.black.withAlphaComponent(0.15)).cgColor
      b.frame = NSRect(x: 440 + CGFloat(i) * 100, y: h - 260, width: 100, height: 40)
      content.addSubview(b)
    }
    field = NSTextField(string: "")
    field.frame = NSRect(x: 60, y: h - 340, width: 400, height: 28)
    field.placeholderString = "夹具输入框"
    content.addSubview(field)
    // 两行正文：验收「框文字」从一行中间拖到另一行中间
    let para = NSTextField(wrappingLabelWithString: "第一行 ALPHA 甲乙丙丁 one\n第二行 BETA 戊己庚辛 two")
    para.font = .systemFont(ofSize: 24, weight: .medium)
    para.textColor = .white
    para.frame = NSRect(x: 60, y: h - 470, width: 600, height: 90)
    content.addSubview(para)
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    NSEvent.addLocalMonitorForEvents(matching: [.keyDown]) { e in
      print("FIXTURE key", e.keyCode, e.characters ?? "")
      fflush(stdout)
      return e
    }
    Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in
      let front = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
      print("FIXTURE state front=\(front) me=\(getpid()) active=\(NSApp.isActive) key=\(self.window.isKeyWindow) field=\(self.field.stringValue)")
      fflush(stdout)
    }
    signal(SIGUSR1, SIG_IGN)
    change = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
    change?.setEventHandler { [weak self] in
      guard let self else { return }
      self.label.stringValue = CHANGED
      let o = self.window.frame.origin
      self.window.setFrameOrigin(NSPoint(x: o.x + 40, y: o.y - 30))
      print("FIXTURE changed")
      fflush(stdout)
    }
    change?.resume()
    DispatchQueue.main.asyncAfter(deadline: .now() + 300) { NSApp.terminate(nil) }
    print("FIXTURE ready pid=\(getpid())")
    fflush(stdout)
  }
}

extension Delegate {
  @objc func toggleSlow() {
    window.title = window.title.hasSuffix(SLOW) ? TITLE : TITLE + SLOW
    print("FIXTURE title", window.title)
    fflush(stdout)
  }
}

let app = NSApplication.shared
let delegate = Delegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
