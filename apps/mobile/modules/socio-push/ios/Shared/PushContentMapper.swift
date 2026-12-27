import Foundation

// What the notification service extension shows for a push (../README.md, Extension). The same rules
// as Android's messaging service (android/.../PushMessages.kt), in plain Swift with no
// UserNotifications in it, so `swift test` runs it; targets/notification-service applies the result.
//
// The relay sends `{aps: {alert: GENERIC_ALERT, mutable-content: 1}, s, p}`: `s` is the relay
// registration id, `p` the aes128gcm ciphertext (base64url) of the server's payload,
// `{kind, title, body, link, tag?, icon?, image?}`. A push too large for APNs comes without `p` and
// without mutable-content, so the extension never sees it.
//
// - No `p`, an unknown registration, no keys, a failed decryption, a payload that isn't one, or a
//   keychain that can't be read (before the first unlock): the relay's text stays ("Socio",
//   "Open the app"), and a tap only opens the app.
// - The workspace locked (Ended, or the lease) or the device clock past its `leaseLockAt`: nothing is
//   decrypted, our generic text shows, and a tap opens the workspace.
// - "Show message text in notifications" off: decrypted for the tap and the inbox file, and our
//   generic text shows.
// - Otherwise the payload's title and body.
//
// `icon` and `image` are never read: fetching them would tell the workspace when and where the phone
// got the push. Nothing here touches the badge.

/// What the mapping reads: the keychain items (PushKeychain's), so the tests can hand in a fake.
public protocol PushContentSource {
  func registration(_ registrationId: String) throws -> PushRegistration?
  /// How many workspaces have a registration on this phone.
  func registeredWorkspaceCount() throws -> Int
  func state(workspaceId: String) throws -> PushWorkspaceState
  func showText() throws -> Bool
  func keys(workspaceId: String) throws -> WebPushKeys?
}

extension PushKeychain: PushContentSource {
  public func registeredWorkspaceCount() throws -> Int {
    Set(try registrations().values.map(\.workspaceId)).count
  }

  public func showText() throws -> Bool {
    try deviceSettings().showText
  }
}

/// Where a push points: the payload's link and tag, and the workspace whose keys decrypted it.
public struct PushTarget: Equatable {
  public let workspaceId: String
  public let link: String
  public let tag: String?

  /// The `userInfo[socio]` entry the app reads on a tap (src/push/taps.ts, `parsePushTarget`).
  public var userInfo: [String: Any] {
    var info: [String: Any] = ["workspaceId": workspaceId, "link": link]
    if let tag {
      info["tag"] = tag
    }
    return info
  }
}

/// The notification's text and where it points.
public struct PushContent: Equatable {
  public let title: String
  public let body: String
  /// The workspace's name when more than one workspace has push on this phone, else nil.
  public let subtitle: String?
  /// `<workspace id>:<tag>`: one conversation's notifications group together, two workspaces' never mix.
  public let threadIdentifier: String?
  /// What a tap opens; nil opens the app as it is.
  public let target: PushTarget?
  /// Whether the push gets an inbox file (decrypted pushes only).
  public let inbox: Bool
}

public enum PushFallback: Equatable {
  case unknownRegistration, noCiphertext, noKeys, undecryptable, notAPayload, keychainUnavailable
}

public enum PushOutcome: Equatable {
  /// Leave the relay's text as it came. The reason is for the log, never shown.
  case relayGeneric(PushFallback)
  case show(PushContent)
}

public enum PushContentMapper {
  /// The key the target goes under in the notification's `userInfo` (src/push/taps.ts, `USER_INFO_KEY`).
  public static let userInfoKey = "socio"
  public static let genericTitle = "Socio"
  public static let genericBody = "New message"

  private static let idPattern = try! NSRegularExpression(pattern: "^[A-Za-z0-9_-]{1,128}$")

  static func isId(_ value: String) -> Bool {
    idPattern.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) != nil
  }

  /// The outcome for a push's `userInfo`, by the device clock `nowMs` (ms since the epoch).
  public static func map(userInfo: [AnyHashable: Any], source: PushContentSource, nowMs: Double) -> PushOutcome {
    guard let registrationId = userInfo["s"] as? String, isId(registrationId) else {
      return .relayGeneric(.unknownRegistration)
    }
    do {
      guard let registration = try source.registration(registrationId) else {
        return .relayGeneric(.unknownRegistration)
      }
      guard let ciphertext = userInfo["p"] as? String, !ciphertext.isEmpty else {
        return .relayGeneric(.noCiphertext)
      }
      let name = registration.name
      let subtitle = try source.registeredWorkspaceCount() > 1 && !name.isEmpty ? name : nil

      // A locked copy, by its flag or by the lease's deadline on the device clock: nothing is decrypted.
      let state = try source.state(workspaceId: registration.workspaceId)
      if state.locked || (state.leaseLockAt.map { nowMs >= $0 } ?? false) {
        return .show(
          PushContent(
            title: genericTitle, body: genericBody, subtitle: subtitle, threadIdentifier: nil,
            target: PushTarget(workspaceId: registration.workspaceId, link: "/", tag: nil), inbox: false))
      }

      guard let body = Base64URL.decode(ciphertext) else {
        return .relayGeneric(.undecryptable)
      }
      guard let keys = try source.keys(workspaceId: registration.workspaceId) else {
        return .relayGeneric(.noKeys)
      }
      guard let plaintext = try? WebPushDecryptor.decrypt(body, keys: keys) else {
        return .relayGeneric(.undecryptable)
      }
      guard let payload = Payload(plaintext) else {
        return .relayGeneric(.notAPayload)
      }
      let showText = try source.showText()
      return .show(
        PushContent(
          title: showText ? payload.title : genericTitle,
          body: showText ? payload.body : genericBody,
          subtitle: subtitle,
          threadIdentifier: payload.tag.map { "\(registration.workspaceId):\($0)" },
          target: PushTarget(workspaceId: registration.workspaceId, link: payload.link, tag: payload.tag),
          inbox: true))
    } catch {
      return .relayGeneric(.keychainUnavailable)
    }
  }

  /// The inbox file for a decrypted push (modules/socio-push/src/push.ts, `parseInboxEntry`): never a title or body.
  public static func inboxFile(_ target: PushTarget, receivedAtMs: Double) throws -> Data {
    let entry: [String: Any] = [
      "workspaceId": target.workspaceId,
      "link": target.link,
      "tag": target.tag ?? NSNull(),
      "receivedAt": receivedAtMs.rounded(.down),
    ]
    return try JSONSerialization.data(withJSONObject: entry, options: [.sortedKeys])
  }

  /// The server's payload (src/server/notifications/push.ts), the fields shown. `icon` and `image` aren't read at all.
  struct Payload {
    let kind: String
    let title: String
    let body: String
    let link: String
    let tag: String?

    init?(_ plaintext: Data) {
      guard
        let text = String(data: plaintext, encoding: .utf8),
        let data = text.data(using: .utf8),
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
        let kind = json["kind"] as? String,
        let title = json["title"] as? String,
        let body = json["body"] as? String,
        let link = json["link"] as? String,
        link.hasPrefix("/"), !link.hasPrefix("//")
      else {
        return nil
      }
      let tag: String?
      switch json["tag"] {
      case nil, is NSNull: tag = nil
      case let value as String: tag = value.isEmpty ? nil : value
      default: return nil
      }
      (self.kind, self.title, self.body, self.link, self.tag) = (kind, title, body, link, tag)
    }
  }
}
