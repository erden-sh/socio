import UIKit

// The app lock's cover on iOS is a FullWindowOverlay (src/screens/cover-layer.tsx), a view added
// to the app's own window. React Native's Alert and Alert.prompt (RCTAlertController) show in a
// window of their own at UIWindowLevelAlert + 1, above the app's window and so above the cover
// (socio-179). While the cover is closed, every visible window above the app's window is hidden,
// and so is each that becomes visible meanwhile; they show again as the cover opens. Hiding a
// window dismisses nothing, so the alert keeps its buttons and callbacks. The keyboard's windows
// are never touched: each hidden window ends its editing first, so the prompt's field gives the
// keyboard up, and the person taps the field again after unlocking.
//
// Not compiled on Linux: build it on a Mac (README.md, Building on iOS).
@MainActor
final class DialogCover {
  private let hidden = NSHashTable<UIWindow>.weakObjects()
  private var observer: NSObjectProtocol?

  /// Hides (true) or shows again (false) the windows above the app's; answers how many.
  func setCovered(_ covered: Bool) -> Int {
    covered ? cover() : uncover()
  }

  private func cover() -> Int {
    if observer == nil {
      observer = NotificationCenter.default.addObserver(
        forName: UIWindow.didBecomeVisibleNotification, object: nil, queue: .main
      ) { [weak self] note in
        MainActor.assumeIsolated {
          if let window = note.object as? UIWindow {
            self?.hideIfAbove(window)
          }
        }
      }
    }
    let before = hidden.count
    for window in Self.windows() {
      hideIfAbove(window)
    }
    return hidden.count - before
  }

  private func uncover() -> Int {
    if let observer {
      NotificationCenter.default.removeObserver(observer)
    }
    observer = nil
    // RCTAlertController's hide leaves a gone alert's window with no scene: it stays hidden.
    let again = hidden.allObjects.filter { $0.windowScene != nil }
    hidden.removeAllObjects()
    for window in again {
      window.isHidden = false
    }
    again.max { $0.windowLevel < $1.windowLevel }?.makeKey()
    return again.count
  }

  private func hideIfAbove(_ window: UIWindow) {
    guard !window.isHidden, window.windowLevel > Self.appLevel(), !Self.isKeyboard(window) else {
      return
    }
    window.endEditing(true)
    window.isHidden = true
    hidden.add(window)
  }

  private static func windows() -> [UIWindow] {
    UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
  }

  /// The app's own window's level (the app delegate's window, which holds React Native's root).
  private static func appLevel() -> UIWindow.Level {
    (UIApplication.shared.delegate?.window ?? nil)?.windowLevel ?? .normal
  }

  /// UIKit's keyboard and text effects windows (UIRemoteKeyboardWindow, UITextEffectsWindow, ...).
  private static func isKeyboard(_ window: UIWindow) -> Bool {
    let name = NSStringFromClass(type(of: window))
    return name.contains("Keyboard") || name.contains("TextEffects")
  }
}
