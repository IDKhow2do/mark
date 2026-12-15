# NSH pull request (to be opened by the maintainer of this repo)

Branch: `macos-view-state-reentrancy`, one commit on top of `main` at 8eb74cd. It is local in `~/work/oss/nsh` and has not been pushed.

Title:

```
macos: Answer in-process accessibility requests on the main thread
```

Body:

---

## Background

Our app is a screen-annotation tool built on NSH. While the user picks something on screen, it shows a full-screen overlay window. The overlay updates at frame rate as the pointer moves: a hover highlight, a name label and a drag ghost. To name what is under the pointer, the app's Rust code reads other apps' accessibility trees from NSH's blocking pool (`off_thread`).

## Symptom

On NSH 0.9.0 the process panicked on `nsh-tasks`:

```
thread 'nsh-tasks' panicked at nsh-platform-macos-0.9.0/src/view.rs:2788:28:
RefCell already mutably borrowed
```

`view.rs:2788` is `NshView::state()`. The panic unwound through AppKit's accessibility frames. The full-screen overlay stayed up and kept all pointer input, so the user's machine looked frozen.

## Root cause

AppKit answers an `AXUIElement` client in the **same process** on the **client's thread**. Clients in other processes are answered on the main thread. Our code made a system-wide `AXUIElementCopyElementAtPosition` from a background thread. Where one of our own windows was topmost (a panel at `NSStatusWindowLevel` above an auto-hidden menu bar), AppKit ran this on that background thread:

```
CopyElementAtPosition (AppKit, in-process handler)
-[NSApplication(NSApplicationAccessibility) accessibilityHitTest:]
-[NSWindow(NSWindowAccessibility) accessibilityHitTest:]
-[NSView _hitTestForContext:point:preferPointOverContext:]   (holds the view hierarchy lock)
  -> -[NshView hitTest:]                                     (self.mtm(), state)
-> NshView accessibilityRole / accessibilityFrame / accessibilityChildren / accessibilityAttributeNames …
  -> NshView::state()  — RefCell::borrow while the main thread holds state_mut()
```

An app-scoped hit test on the app's own pid behaves the same way. A plain AppKit app (no NSH) whose `NSView` subclass logs the thread shows that all of these are called with `Thread.isMainThread == false`.

## The fix and why it is safe

- **`access::on_main(request)`.** It runs one `NSAccessibility` method on the main thread and returns its answer.
  - On the main thread it runs in place, so VoiceOver, UI tests and all existing callers see no change.
  - Off the main thread it uses `DispatchQueue::main().exec_sync`, so the request reads the main thread's state after the current batch, never during it.
  - The request and its answer cross threads only while the caller waits. `exec_sync` returns after the block has run, so they are never used by two threads at once.
  - In the crate's unit tests (`cfg(test)`), the views live on libtest's threads and no main queue runs, so it runs in place.
- **Every `NSAccessibility` method NSH implements is wrapped.** That is `NshView` (`view.rs`), the text input classes (`text_input.rs`), table cells, scroll bars, text spans and the FPS meter. The wrap is mechanical: each body is unchanged inside `on_main(|| { … })`. `git diff -w` shows only the added lines.
- **`hitTest:` cannot hop.** AppKit calls it while holding its view hierarchy lock. The main thread's `-[NSView setFrame:]` takes that lock for writing, so a synchronous hop deadlocks. We reproduced this: `_lockForWriting:` on main against `exec_sync` on the client thread.
  - Off the main thread, `hitTest:` returns `[super hitTest:]`: AppKit's own geometry, with no NSH state. This is the hit test AppKit already does for its own views under that lock.
  - On the main thread it is unchanged: pointer events and NSH's own picking.
  - The difference off the main thread is that NSH's root picking (layer transforms, `pointerEvents`) does not apply to an in-process client's hit test. The element it finds is still answered from the main thread's state.
- **Deadlock analysis for the other methods.** Off the main thread, the caller waits for the main queue, and the main thread never waits for that caller. The main thread still services the main queue in modal and tracking loops, which are common modes. The native test below runs the hop against per-frame `setFrame:` updates with no hang.
- **No public API changes. No new dependencies.**

## How it was verified

- **New native test** `tests/accessibility/other_thread.rs`, in the existing `accessibility` harness. It mounts a view that changes its label, text and width every frame. A background thread then repeatedly reads `accessibilityChildren`, `accessibilityFrame` and `accessibilityLabel` directly. It also hit-tests the app through the accessibility API (`AXUIElementCopyElementAtPosition` on its own pid) and reads `AXRole`, `AXPosition`, `AXSize`, `AXChildren` and `AXParent` of the hit element. Each answer must equal the main thread's.
  - Before the fix it fails with `RefCell already mutably borrowed`, or with objc2's "main-thread-only object … not on the main thread" from `hitTest:`.
  - After the fix: `479 reads, 479 hit tests`, ok.
  - Without accessibility trust the hit-test half is skipped and the direct reads still run.
- `cargo test -p nsh-platform-macos --test accessibility`: all cases pass.
- `cargo test -p nsh-platform-macos --features dev --lib`: 379 passed, 10 ignored.
- `cargo clippy -p nsh-platform-macos -p nsh-macos-host -p nsh-macos-app -p nsh-extra --all-targets --features nsh-platform-macos/dev,nsh-extra/location,nsh-extra/share,nsh-extra/speech`: clean. The only warnings are the existing `unused dependency nsh-extra` manifest warnings of the host and app crates.
- **Formatting.** Stable `rustfmt` was run on the changed files outside the `define_class!` bodies. Nightly is not installed here, so `cargo +nightly fmt --all` should be run before merge.
- **In the real app.** The app was built against a 0.9.0 copy with the same change (`[patch.crates-io]`). A background thread then hit-tested the app's own windows at the pointer, about every 2 ms, while the overlay followed the pointer across another window.
  - Unpatched 0.9.0: it panicked at `view.rs:2788:28` after 4.5 s.
  - Patched: 1500 queries over 30 s, no panic.

## Windows #3758

Windows #3758 (#3763, #3910) had the same symptom, a `RefCell` borrow panic in a platform callback. Its cause was same-thread reentrancy: a borrow held across `Shutdown`, which pumps messages. This bug is a cross-thread access by AppKit's in-process accessibility server, so it needs a different fix: route the work to the owning thread instead of releasing a borrow earlier.

## Public API

None.

## Design record

Maintainers.

---

Notes for the person opening it:

- The commit's author is this machine's local git identity. Amend it to your GitHub identity before pushing if you want it attributed that way: `git commit --amend --reset-author --no-edit`.
- No issue exists yet. It is a bug fix, which CONTRIBUTING says needs no prior issue.
