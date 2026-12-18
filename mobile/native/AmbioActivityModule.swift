import ActivityKit
import CryptoKit
import ExpoModulesCore
import Foundation

public final class AmbioActivityModule: Module {
  private var watching: [Task<Void, Never>] = []

  public func definition() -> ModuleDefinition {
    Name("AmbioActivity")
    Events("changed")

    OnStartObserving {
      if #available(iOS 16.2, *) { self.observe() }
    }
    OnStopObserving { self.cancel() }
    OnDestroy { self.cancel() }

    Function("enabled") { () -> Bool in
      if #available(iOS 16.2, *) { return ActivityAuthorizationInfo().areActivitiesEnabled }
      return false
    }

    Function("current") { () -> [[String: Any]] in
      guard #available(iOS 16.2, *) else { return [] }
      return Activity<Lookout>.activities.map { activity in
        let info = activity.attributes
        return [
          "id": info.id, "host": info.host, "workspace": info.workspace,
          "conversation": info.conversation, "turn": info.turn, "preview": info.title != nil,
          "token": activity.pushToken?.map { String(format: "%02x", $0) }.joined() ?? "",
          "key": info.secret.base64EncodedString(), "bundle": Bundle.main.bundleIdentifier ?? ""
        ]
      }
    }

    // ActivityKit stops listing an ended activity before its card disappears.
    Function("recent") { (id: String) -> [String: String]? in
      let defaults = UserDefaults.standard
      guard defaults.string(forKey: "lookout.id") == id,
            defaults.double(forKey: "lookout.until") > Date().timeIntervalSince1970 else { return nil }
      return defaults.dictionary(forKey: "lookout.route") as? [String: String]
    }

    AsyncFunction("begin") { (attributes: String, update: String) throws -> Void in
      guard #available(iOS 16.2, *) else { return }
      let info = try JSONDecoder().decode(Lookout.self, from: Data(attributes.utf8))
      let content = try self.content(info, update)
      _ = try Activity.request(attributes: info, content: content, pushType: .token)
      let defaults = UserDefaults.standard
      defaults.set(info.id, forKey: "lookout.id")
      defaults.set(Date().timeIntervalSince1970 + 8 * 3600 + 90, forKey: "lookout.until")
      defaults.set(["host": info.host, "workspace": info.workspace,
                    "conversation": info.conversation, "turn": info.turn], forKey: "lookout.route")
      self.observe()
      self.sendEvent("changed")
    }.runOnQueue(.main)

    AsyncFunction("sync") { (id: String, update: String, finish: Bool) async throws -> Void in
      guard #available(iOS 16.2, *),
            let activity = Activity<Lookout>.activities.first(where: { $0.attributes.id == id }) else { return }
      if update.isEmpty {
        await activity.end(nil, dismissalPolicy: .immediate)
        return
      }
      let content = try self.content(activity.attributes, update)
      if finish {
        await activity.end(content, dismissalPolicy: .after(Date().addingTimeInterval(90)))
      } else {
        await activity.update(content)
      }
    }

    Function("resolve") { (id: String, action: String, proof: String) -> [String: String]? in
      guard #available(iOS 16.2, *),
            let live = Activity<Lookout>.activities.first(where: { $0.attributes.id == id }),
            live.activityState == .active,
            let prompt = live.attributes.read(live.content.state)?.prompt,
            (prompt.deadline ?? .infinity) > Date().timeIntervalSince1970 * 1000,
            proof == live.attributes.proof(prompt, action) else { return nil }
      var result = ["request": prompt.id, "question": prompt.question]
      if let index = Int(action), prompt.choices.indices.contains(index) {
        result["choice"] = prompt.choices[index]
      }
      return result
    }
  }

  private func cancel() {
    watching.forEach { $0.cancel() }
    watching.removeAll()
  }

  @available(iOS 16.2, *)
  private func observe() {
    cancel()
    for activity in Activity<Lookout>.activities {
      watching.append(Task { [weak self] in
        for await _ in activity.pushTokenUpdates {
          if Task.isCancelled { break }
          self?.sendEvent("changed")
        }
      })
      watching.append(Task { [weak self] in
        for await state in activity.activityStateUpdates {
          if Task.isCancelled { break }
          if state == .ended || state == .dismissed {
            self?.sendEvent("changed")
            break
          }
        }
      })
    }
  }

  @available(iOS 16.2, *)
  private func content(_ info: Lookout, _ text: String) throws -> ActivityContent<Lookout.ContentState> {
    let data = Data(text.utf8)
    let update = try JSONDecoder().decode(Lookout.Update.self, from: data)
    let sealed = try AES.GCM.seal(data, using: SymmetricKey(data: info.secret))
    let limit = Date().addingTimeInterval(15 * 60)
    let expiry = update.prompt?.deadline.map { Date(timeIntervalSince1970: $0 / 1000) } ?? limit
    return ActivityContent(state: Lookout.ContentState(box: sealed.combined!.base64EncodedString()),
      staleDate: min(expiry, limit))
  }
}
