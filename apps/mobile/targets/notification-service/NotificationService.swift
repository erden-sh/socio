import Foundation
import UserNotifications

// The notification service extension (expo-target.config.js; modules/socio-push/README.md,
// Extension). The relay's push arrives as `{aps: {alert: "Socio" / "Open the app",
// mutable-content: 1}, s, p}`; this decrypts `p` with the workspace's keys from the keychain group it
// shares with the app, and shows what PushContentMapper decides. Anything it can't do leaves the
// relay's text, and so does running out of time.
final class NotificationService: UNNotificationServiceExtension {
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var original: UNNotificationContent?

  override func didReceive(
    _ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    self.contentHandler = contentHandler
    original = request.content
    let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
    deliver(Self.fill(content, userInfo: request.content.userInfo))
  }

  override func serviceExtensionTimeWillExpire() {
    // The relay's text, as it came: never half of ours.
    if let original {
      deliver(original)
    }
  }

  private func deliver(_ content: UNNotificationContent) {
    contentHandler?(content)
    contentHandler = nil
  }

  private static func fill(_ content: UNMutableNotificationContent, userInfo: [AnyHashable: Any])
    -> UNNotificationContent
  {
    // The extension's only keychain group is the one it shares with the app, so it is the default.
    guard let group = try? PushKeychain.defaultAccessGroup() else {
      return content
    }
    let nowMs = Date().timeIntervalSince1970 * 1000
    let outcome = PushContentMapper.map(userInfo: userInfo, source: PushKeychain(accessGroup: group), nowMs: nowMs)
    guard case .show(let shown) = outcome else {
      return content
    }
    content.title = shown.title
    content.body = shown.body
    if let subtitle = shown.subtitle {
      content.subtitle = subtitle
    }
    if let thread = shown.threadIdentifier {
      content.threadIdentifier = thread
    }
    if let target = shown.target {
      var info = content.userInfo
      // The ciphertext stays out of what the app and the system keep: the target is all a tap needs.
      info.removeValue(forKey: "p")
      info[PushContentMapper.userInfoKey] = target.userInfo
      content.userInfo = info
      if shown.inbox {
        try? PushInbox(appGroup: appGroup).write(PushContentMapper.inboxFile(target, receivedAtMs: nowMs))
      }
    }
    return content
  }

  /// `group.<app bundle id>`: the extension's bundle id is the app's plus `.NotificationService`.
  private static var appGroup: String? {
    guard let id = Bundle.main.bundleIdentifier, id.hasSuffix(".NotificationService") else {
      return nil
    }
    return "group." + id.dropLast(".NotificationService".count)
  }
}
