import ActivityKit
import CryptoKit
import Foundation

// Attributes are supplied locally, once, when Ambio starts following a turn.
// Only the encrypted ContentState travels through APNs.
@available(iOS 16.2, *)
struct Lookout: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    let box: String
  }

  struct Prompt: Codable {
    let id: String
    let question: String
    let choices: [String]
    let deadline: Double?
  }

  struct Update: Codable {
    let phase: String
    let at: Double
    let prompt: Prompt?
  }

  let id: String
  let host: String
  let workspace: String
  let conversation: String
  let turn: String
  let start: Double
  let agent: String
  let client: String
  let title: String?
  let scheme: String
  let secret: Data

  func read(_ state: ContentState) -> Update? {
    guard let data = Data(base64Encoded: state.box),
          let sealed = try? AES.GCM.SealedBox(combined: data),
          let plain = try? AES.GCM.open(sealed, using: SymmetricKey(data: secret)) else { return nil }
    return try? JSONDecoder().decode(Update.self, from: plain)
  }

  // The URL scheme is public. Bind an answer to this exact prompt and choice,
  // even if a fresh activity update re-encrypts the same question.
  func proof(_ prompt: Prompt, _ action: String) -> String {
    let fields = [id, action, prompt.id, prompt.question] + prompt.choices
    let input = fields.map { "\($0.utf8.count):\($0)" }.joined()
    let key = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: secret),
      info: Data("ambio-lookout-link".utf8), outputByteCount: 32)
    return HMAC<SHA256>.authenticationCode(for: Data(input.utf8), using: key)
      .map { String(format: "%02x", $0) }.joined()
  }

  func link(_ prompt: Prompt? = nil, _ action: String = "") -> URL? {
    let query = prompt.map { "?action=\(action)&proof=\(proof($0, action))" } ?? ""
    return URL(string: "\(scheme)://live/\(id)\(query)")
  }
}
