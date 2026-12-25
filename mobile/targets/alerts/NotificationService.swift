import CryptoKit
import Foundation
import Security
import UserNotifications

/// Opens a notification's words on the phone. They arrive sealed
/// (host/remote/alerts.ts); without the key, the relay's generic line stays.
final class NotificationService: UNNotificationServiceExtension {
  private struct Alert: Decodable {
    let title: String
    let subtitle: String?
    let body: String
    let host: String
    let workspace: String?
    let conversation: String?
  }

  override func didReceive(_ request: UNNotificationRequest,
                           withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent,
          let box = content.userInfo["box"] as? String,
          let alert = unseal(box) else { return contentHandler(request.content) }
    content.title = alert.title
    content.subtitle = alert.subtitle ?? ""
    content.body = alert.body
    content.threadIdentifier = alert.conversation ?? ""
    // expo-notifications gives the app a remote notification's "body" as its data.
    var route = ["host": alert.host]
    route["workspace"] = alert.workspace
    route["conversation"] = alert.conversation
    content.userInfo = ["body": route]
    contentHandler(content)
  }

  private func unseal(_ box: String) -> Alert? {
    guard let data = Data(base64Encoded: box),
          let sealed = try? AES.GCM.SealedBox(combined: data) else { return nil }
    for (host, key) in keys() {
      guard let secret = Data(base64Encoded: key), secret.count == 32,
            let plain = try? AES.GCM.open(sealed, using: SymmetricKey(data: secret)),
            let alert = try? JSONDecoder().decode(Alert.self, from: plain) else { continue }
      // A computer speaks only for itself.
      return alert.host == host ? alert : nil
    }
    return nil
  }

  /// One key per paired computer. The app keeps them as the only item in this
  /// extension's own Keychain group, which is all this extension can read
  /// (mobile/src/remote/alertKeys.ts).
  private func keys() -> [String: String] {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecReturnData as String: true,
    ]
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return [:] }
    return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
  }
}
