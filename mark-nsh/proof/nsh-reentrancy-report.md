# macOS: in-process accessibility requests read NshView state off the main thread

NSH 0.9.0, `nsh-platform-macos`, macOS 27 (Darwin 27.0), Apple silicon. Also present on `main` at 8eb74cd.

## Symptom

A full-screen, click-through-free overlay app (a screen-annotation tool) froze the whole machine. Its log ends with:

```
ERROR panic: thread 'nsh-tasks' panicked at nsh-platform-macos-0.9.0/src/view.rs:2788:28:
RefCell already mutably borrowed
```

`view.rs:2788` is `NshView::state()` (`self.ivars().state.borrow()`). The thread is `nsh-tasks`, which is NSH's blocking pool (`off_thread`), not the main thread.

The overlay covered every screen and took all pointer input. When the panic unwound through AppKit's accessibility frames, the overlay stayed up, and the user could not click anything.

## Root cause

AppKit answers an `AXUIElement` client **in the same process** on the client's own thread. Clients in other processes (VoiceOver, UI tests) are answered on the main thread. Both of these in-process calls, made from a background thread, run AppKit's accessibility code on that thread:

- a system-wide hit test (`AXUIElementCopyElementAtPosition` on the system-wide element) at a point where one of the app's own windows is on top;
- the same hit test on the app's own application element.

AppKit runs the following on that thread:

- `-[NSApplication accessibilityHitTest:]`, then `-[NSWindow accessibilityHitTest:]` and `-[NSView _hitTestForContext:…]`. This calls the views' `hitTest:` while AppKit holds its view hierarchy lock.
- Then the hit element's getters: `accessibilityRole`, `accessibilityFrame`, `accessibilityChildren`, `accessibilityAttributeNames`, and so on.

NshView implements `hitTest:` and many `NSAccessibility` methods. They read `ViewState`, a main-thread `RefCell` (`state()`, `try_state()`, `self.mtm()`). When the main thread holds `state_mut()` while it applies a mount batch, the background thread's `borrow()` panics. When it does not, the read is still a data race on a non-`Sync` cell.

### Call path in the crash

1. The app's Rust code runs on `nsh-tasks` (`off_thread`). It asks which window element is under the pointer with a system-wide `AXUIElementCopyElementAtPosition`.
2. The topmost window at that point is the app's own window: a panel at `NSStatusWindowLevel` above an auto-hidden menu bar.
3. HIServices calls AppKit's in-process handler, `CopyElementAtPosition`.
4. That calls `-[NSApplication accessibilityHitTest:]`, then `-[NSWindow accessibilityHitTest:]`, then `NshView hitTest:` and the `NSAccessibility` getters. All of this runs on `nsh-tasks`.
5. Each of those calls `NshView::state()`, which panics because the main thread holds `state_mut()`.

### Experiment

The experiment is a plain AppKit app with no NSH. It overrides `hitTest:`, `accessibilityHitTest:`, `accessibilityRole`, `accessibilityFrame` and `accessibilityChildren` on an `NSView` subclass and logs `Thread.isMainThread`. It makes one system-wide hit test from a dispatch queue over its own window, and one app-scoped hit test on its own pid.

All of these overrides log `main=false`. The `hitTest:` stack is:

```
-[NSApplication(NSApplicationAccessibility) accessibilityHitTest:]
-[NSWindow(NSWindowAccessibility) accessibilityHitTest:]
-[NSView _hitTestForContext:point:preferPointOverContext:]
___setUpHitTestingMethodCompatibility_block_invoke  ->  -[Probe hitTest:]
```

The app-scoped hit test on another app (Finder) and the system-wide `AXFocusedApplication` query do not call into the app's own views.

## Minimal repro

The app's own Rust code runs on a background thread: either `off_thread` or a plain `std::thread`. In a loop, it calls `AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(getpid()), x, y)` at a point over one of its NSH windows, then reads `AXRole`, `AXPosition`, `AXSize` and `AXChildren` of the result. Meanwhile the UI updates every frame (a hover highlight that follows the pointer).

On the reporter's machine, NSH 0.9.0 panics at `view.rs:2788` within about 5 s (after about 500 queries). The upstream branch includes a native test that does this: `crates/nsh-platform-macos/tests/accessibility/other_thread.rs`.

## Fix (branch `macos-view-state-reentrancy`)

- Every `NSAccessibility` method that NSH implements runs on the main thread, through `access::on_main`. Off the main thread, it hands the request to the main queue with `exec_sync` and returns the main thread's answer. On the main thread, and in the crate's unit tests, it runs in place.
- `hitTest:` cannot wait for the main thread: AppKit calls it while holding the view hierarchy lock, which the main thread's `setFrame:` waits for. A synchronous hop there deadlocks. This was reproduced: `-[NSViewHierarchyLock _lockForWriting:]` on main, against `exec_sync` on the client thread. Off the main thread, `hitTest:` therefore answers with AppKit's own geometry and does not touch NSH state.

See `nsh-pr.md` for the PR text.

## Relation to Windows #3758

Windows #3758 (fixed by #3763 and #3910) was same-thread reentrancy: a borrow of the video engine was held across `Shutdown`, which pumps messages and re-enters. This bug is a cross-thread access from AppKit's in-process accessibility server. The symptom (a `RefCell` borrow panic in a platform callback) is the same, but the cause and the fix differ.

## What the app does meanwhile

The fix landed upstream as #6186 and shipped in NSH 0.10.0; the app now builds on 0.10.1. It still keeps two protections of its own:

- **No in-process accessibility queries.** It no longer makes a system-wide hit test. It asks only other apps, by pid, and never its own pid.
- **A native watchdog.** It does not depend on the JS runtime or on NSH's views. It hides the full-screen overlay if the UI stops reporting, if the main queue stops answering, or if a panic comes from `nsh-platform`. If that does not work, it ends the process.
