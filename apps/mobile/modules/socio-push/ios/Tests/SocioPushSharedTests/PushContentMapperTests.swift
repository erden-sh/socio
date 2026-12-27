import CryptoKit
import Foundation
import XCTest

@testable import SocioPushShared

// The extension's mapping (PushContentMapper) against a fake keychain and ../../../vectors.json's
// `payload`: a server payload web-push encrypted to test keys. The same cases as Android's
// PushMessagesTest.
final class PushContentMapperTests: XCTestCase {
  private struct Vectors: Decodable {
    struct Payload: Decodable {
      let plaintext, uaPrivate, authSecret, body: String
    }
    let payload: Payload
  }

  private static let vectors: Vectors = {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()  // SocioPushSharedTests
      .deletingLastPathComponent()  // Tests
      .deletingLastPathComponent()  // ios
      .deletingLastPathComponent()  // socio-push
      .appendingPathComponent("vectors.json")
    return try! JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
  }()

  private final class FakeSource: PushContentSource {
    var registrations: [String: PushRegistration] = [:]
    var states: [String: PushWorkspaceState] = [:]
    var keysByWorkspace: [String: WebPushKeys] = [:]
    var show = true
    var failing = false

    func registration(_ registrationId: String) throws -> PushRegistration? {
      if failing { throw PushKeychainError.status(-25308) }  // errSecInteractionNotAllowed
      return registrations[registrationId]
    }
    func registeredWorkspaceCount() throws -> Int { Set(registrations.values.map(\.workspaceId)).count }
    func state(workspaceId: String) throws -> PushWorkspaceState { states[workspaceId] ?? PushWorkspaceState() }
    func showText() throws -> Bool { show }
    func keys(workspaceId: String) throws -> WebPushKeys? { keysByWorkspace[workspaceId] }
  }

  private let now = 1_800_000_000_000.0

  private func source() throws -> FakeSource {
    let v = Self.vectors.payload
    let source = FakeSource()
    source.registrations["r-1"] = PushRegistration(workspaceId: "ws-a", name: "Acme")
    source.keysByWorkspace["ws-a"] = WebPushKeys(
      privateKey: try P256.KeyAgreement.PrivateKey(rawRepresentation: Base64URL.decode(v.uaPrivate)!),
      authSecret: Base64URL.decode(v.authSecret)!)
    return source
  }

  private func push(_ registration: String = "r-1", p: String? = vectors.payload.body) -> [AnyHashable: Any] {
    var info: [AnyHashable: Any] = ["aps": ["alert": ["title": "Socio", "body": "Open the app"], "mutable-content": 1], "s": registration]
    if let p {
      info["p"] = p
    }
    return info
  }

  func testShowsThePayloadsTitleAndBody() throws {
    let outcome = PushContentMapper.map(userInfo: push(), source: try source(), nowMs: now)
    XCTAssertEqual(
      outcome,
      .show(
        PushContent(
          title: "Release prep", body: "Question on host-a", subtitle: nil, threadIdentifier: "ws-a:f-3a9c",
          target: PushTarget(workspaceId: "ws-a", link: "/plugins/factory?machine=host-a&needs=q-1", tag: "f-3a9c"),
          inbox: true)))
  }

  func testNamesTheWorkspaceWhenThePhoneHasMoreThanOne() throws {
    let source = try source()
    source.registrations["r-2"] = PushRegistration(workspaceId: "ws-b", name: "Globex")
    guard case .show(let content) = PushContentMapper.map(userInfo: push(), source: source, nowMs: now) else {
      return XCTFail("not shown")
    }
    XCTAssertEqual(content.subtitle, "Acme")
  }

  func testShowTextOffKeepsTheTargetAndHidesTheText() throws {
    let source = try source()
    source.show = false
    guard case .show(let content) = PushContentMapper.map(userInfo: push(), source: source, nowMs: now) else {
      return XCTFail("not shown")
    }
    XCTAssertEqual(content.title, PushContentMapper.genericTitle)
    XCTAssertEqual(content.body, PushContentMapper.genericBody)
    XCTAssertEqual(content.target?.tag, "f-3a9c")
    XCTAssertTrue(content.inbox)
  }

  func testALockedCopyDecryptsNothing() throws {
    for state in [PushWorkspaceState(locked: true), PushWorkspaceState(locked: false, leaseLockAt: now - 1)] {
      let source = try source()
      source.states["ws-a"] = state
      source.keysByWorkspace = [:]  // would be relay generic, were anything decrypted
      XCTAssertEqual(
        PushContentMapper.map(userInfo: push(), source: source, nowMs: now),
        .show(
          PushContent(
            title: "Socio", body: "New message", subtitle: nil, threadIdentifier: nil,
            target: PushTarget(workspaceId: "ws-a", link: "/", tag: nil), inbox: false)))
    }
  }

  func testALeaseDeadlineAheadStillDecrypts() throws {
    let source = try source()
    source.states["ws-a"] = PushWorkspaceState(locked: false, leaseLockAt: now + 1)
    guard case .show(let content) = PushContentMapper.map(userInfo: push(), source: source, nowMs: now) else {
      return XCTFail("not shown")
    }
    XCTAssertEqual(content.title, "Release prep")
  }

  func testFallsBackToTheRelaysText() throws {
    let source = try source()
    XCTAssertEqual(PushContentMapper.map(userInfo: push("r-9"), source: source, nowMs: now), .relayGeneric(.unknownRegistration))
    XCTAssertEqual(PushContentMapper.map(userInfo: push("../x"), source: source, nowMs: now), .relayGeneric(.unknownRegistration))
    XCTAssertEqual(PushContentMapper.map(userInfo: push(p: nil), source: source, nowMs: now), .relayGeneric(.noCiphertext))
    XCTAssertEqual(PushContentMapper.map(userInfo: push(p: "not base64!"), source: source, nowMs: now), .relayGeneric(.undecryptable))
    // One character of the ciphertext changed (not the last, whose low bits may be padding).
    var changed = Array(Self.vectors.payload.body)
    changed[120] = changed[120] == "A" ? "B" : "A"
    let tampered = String(changed)
    XCTAssertEqual(PushContentMapper.map(userInfo: push(p: tampered), source: source, nowMs: now), .relayGeneric(.undecryptable))
    source.keysByWorkspace = [:]
    XCTAssertEqual(PushContentMapper.map(userInfo: push(), source: source, nowMs: now), .relayGeneric(.noKeys))
    source.failing = true
    XCTAssertEqual(PushContentMapper.map(userInfo: push(), source: source, nowMs: now), .relayGeneric(.keychainUnavailable))
  }

  func testAPayloadMustBeTheServersShape() {
    func payload(_ json: String) -> PushContentMapper.Payload? { PushContentMapper.Payload(Data(json.utf8)) }
    XCTAssertNotNil(payload(#"{"kind":"message","title":"T","body":"B","link":"/"}"#))
    XCTAssertNil(payload(#"{"kind":"message","title":"T","body":"B","link":"https://example.com/"}"#))
    XCTAssertNil(payload(#"{"kind":"message","title":"T","body":"B","link":"//example.com/"}"#))
    XCTAssertNil(payload(#"{"kind":"message","title":"T","link":"/"}"#))
    XCTAssertNil(payload(#"{"kind":"message","title":"T","body":"B","link":"/","tag":3}"#))
    XCTAssertNil(payload(#"[1]"#))
    XCTAssertEqual(payload(#"{"kind":"message","title":"T","body":"B","link":"/","tag":""}"#)?.tag, nil)
  }

  func testTheInboxFileHoldsNoTitleOrBody() throws {
    let data = try PushContentMapper.inboxFile(
      PushTarget(workspaceId: "ws-a", link: "/chats/c-1", tag: nil), receivedAtMs: 1_800_000_000_123.9)
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    XCTAssertEqual(Set(json.keys), ["workspaceId", "link", "tag", "receivedAt"])
    XCTAssertEqual(json["receivedAt"] as? Double, 1_800_000_000_123)
    XCTAssertTrue(json["tag"] is NSNull)
  }

  func testTheTapTargetIsWhatTheAppReads() {
    let target = PushTarget(workspaceId: "ws-a", link: "/", tag: "t")
    XCTAssertEqual(target.userInfo["workspaceId"] as? String, "ws-a")
    XCTAssertEqual(target.userInfo["link"] as? String, "/")
    XCTAssertEqual(target.userInfo["tag"] as? String, "t")
    XCTAssertNil(PushTarget(workspaceId: "ws-a", link: "/", tag: nil).userInfo["tag"])
    XCTAssertEqual(PushContentMapper.userInfoKey, "socio")
  }
}
