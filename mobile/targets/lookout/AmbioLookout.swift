import ActivityKit
import SwiftUI
import WidgetKit

private let mint = Color(red: 0.61, green: 0.90, blue: 0.82)
private let amber = Color(red: 1, green: 0.77, blue: 0.40)
private let graphite = Color(red: 0.06, green: 0.10, blue: 0.10)

private struct Presentation {
  let info: Lookout
  let update: Lookout.Update?
  let stale: Bool

  init(_ context: ActivityViewContext<Lookout>) {
    info = context.attributes
    update = info.read(context.state)
    stale = context.isStale || update == nil
  }

  var phase: String { stale ? "stale" : update?.phase ?? "stale" }
  var waiting: Bool { phase == "waiting" }
  var stopped: Bool { ["done", "failed", "stopped", "sent"].contains(phase) }
  var color: Color { waiting || phase == "failed" ? amber : stale ? .secondary : mint }
  var prompt: Lookout.Prompt? {
    guard waiting, let prompt = update?.prompt,
          (prompt.deadline ?? .infinity) > Date().timeIntervalSince1970 * 1000 else { return nil }
    return prompt
  }
  var label: String {
    switch phase {
    case "waiting": return "Waiting for you"
    case "sent": return "Reply sent"
    case "done": return "Finished"
    case "failed": return "Run failed"
    case "stopped": return "Stopped"
    case "reading": return "Reading files"
    case "editing": return "Editing files"
    case "testing": return "Running tests"
    case "command": return "Running a command"
    case "search": return "Searching the project"
    case "stale": return "Open Ambio to refresh"
    default: return "Working"
    }
  }

  @ViewBuilder var mark: some View {
    let logos = ["claude-code": "claude", "codex": "codex", "copilot-cli": "githubcopilot",
      "antigravity-cli": "antigravity", "cursor-cli": "cursor", "devin-cli": "devin", "grok": "grok", "muse": "meta"]
    if let name = logos[info.client] {
      Image(name).renderingMode(["claude", "antigravity", "meta"].contains(name) ? .original : .template)
        .resizable().scaledToFit().foregroundStyle(.white)
    } else {
      Image(systemName: "terminal").resizable().scaledToFit().foregroundStyle(mint)
    }
  }

  @ViewBuilder func clock(compact: Bool = false) -> some View {
    let start = Date(timeIntervalSince1970: info.start / 1000)
    Group {
      if compact && (waiting || stopped || stale) {
        symbol
      } else if stale {
        Image(systemName: "arrow.clockwise")
      } else if stopped || waiting {
        let total = max(0, Int(((update?.at ?? info.start) - info.start) / 1000))
        Text(String(format: "%d:%02d", total / 60, total % 60))
      } else {
        Text(timerInterval: start...start.addingTimeInterval(8 * 3600), countsDown: false)
          .multilineTextAlignment(.trailing)
          .frame(width: compact ? 53 : 68)
      }
    }
    .font(.system(size: compact ? 13 : 15, weight: .semibold).monospacedDigit())
    .foregroundStyle(color).lineLimit(1).minimumScaleFactor(0.75)
  }

  var symbol: some View {
    Image(systemName: stale ? "arrow.clockwise" : waiting ? "pause.fill" :
      phase == "failed" ? "exclamationmark.triangle.fill" : phase == "stopped" ? "stop.fill" : "checkmark")
  }

  var leading: some View {
    HStack(spacing: 6) {
      mark.frame(width: 21, height: 21).accessibilityHidden(true)
      Text(info.agent).font(.system(size: 15, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.78)
    }.foregroundStyle(.white)
  }

  var detail: some View {
    HStack(spacing: 6) {
      Group {
        if waiting || stopped || stale { symbol.font(.system(size: 12, weight: .bold)) }
        else {
          HStack(spacing: 1.5) {
            ForEach(0..<5) { n in
              Capsule().frame(width: 2, height: [CGFloat(6), 11, 8, 5, 12][n])
            }
          }
        }
      }.foregroundStyle(color).accessibilityHidden(true)
      Text(label).foregroundStyle(waiting ? amber : .white.opacity(0.82))
        .lineLimit(1).minimumScaleFactor(0.78)
    }.font(.system(size: 14)).id(phase).transition(.opacity)
  }

  var scene: some View {
    ZStack {
      Image("lookout-night").resizable()
      Image("lookout-night-sky").resizable()
      GeometryReader { size in
        Circle().fill(amber).frame(width: 2.5, height: 2.5).shadow(color: amber, radius: 2)
          .position(x: size.size.width * 0.69, y: size.size.height * 0.14)
      }
    }.aspectRatio(780 / 342, contentMode: .fit).accessibilityHidden(true)
  }

  var status: some View {
    VStack(alignment: .leading, spacing: 5) {
      if let title = info.title {
        Text(title).privacySensitive().font(.system(size: 18, weight: .semibold))
          .lineLimit(1).foregroundStyle(.white)
      }
      detail
    }
    .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
    .padding(.trailing, 104)
    .background(alignment: .trailing) { scene.frame(width: 155).offset(x: 15) }
  }

  func answers(_ question: Lookout.Prompt) -> some View {
    // Only offer a one-tap answer when the complete question fits.
    ViewThatFits(in: .vertical) {
      choices(question)
        .fixedSize(horizontal: false, vertical: true)
      if let url = info.link(question, "reply") {
        Link(destination: url) {
          Label("Open question", systemImage: "square.and.pencil")
            .frame(maxWidth: .infinity, minHeight: 42)
            .background(mint.opacity(0.14), in: Capsule())
        }.foregroundStyle(mint)
      }
    }.frame(maxHeight: 80)
  }

  func choices(_ question: Lookout.Prompt) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(question.question).font(.system(size: 14)).lineLimit(nil)
      HStack(spacing: 6) {
        ForEach(question.choices.indices, id: \.self) { i in
          if let url = info.link(question, String(i)) {
            Link(destination: url) {
              Text(question.choices[i]).lineLimit(nil)
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(.white.opacity(0.14), in: Capsule()).foregroundStyle(mint)
            }
          }
        }
        if let url = info.link(question, "reply") {
          Link(destination: url) {
            HStack(spacing: 5) {
              Image(systemName: "square.and.pencil")
              if question.choices.isEmpty { Text("Write a reply") }
            }.frame(minWidth: 40, minHeight: 40).background(mint.opacity(0.14), in: Capsule())
          }.accessibilityLabel("Write a reply")
        }
      }.font(.system(size: 13, weight: .semibold))
    }.privacySensitive().foregroundStyle(.white)
  }

  // Keep questions within the system's height limit, even on smaller phones.
  var body: some View {
    Group {
      if let prompt {
        VStack(alignment: .leading, spacing: 4) {
          detail.frame(maxWidth: .infinity, alignment: .leading)
            .background(alignment: .trailing) { scene.frame(width: 74).offset(y: -5) }
          answers(prompt)
        }
      } else { status }
    }.modifier(StatusTransition(phase: phase))
  }
}

private struct StatusTransition: ViewModifier {
  @Environment(\.accessibilityReduceMotion) var reduceMotion
  let phase: String

  func body(content: Content) -> some View {
    content.animation(reduceMotion ? nil : .easeInOut(duration: 0.24), value: phase)
  }
}

@main
struct AmbioLookout: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: Lookout.self) { context in
      let view = Presentation(context)
      VStack(alignment: .leading, spacing: 7) {
        HStack { view.leading; Spacer(); view.clock() }
        view.body
      }
      .padding(.horizontal, 17).padding(.vertical, 12)
      .activityBackgroundTint(graphite).activitySystemActionForegroundColor(mint)
      .widgetURL(view.info.link())
    } dynamicIsland: { context in
      let view = Presentation(context)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { view.leading }
        DynamicIslandExpandedRegion(.trailing) { view.clock() }
        DynamicIslandExpandedRegion(.bottom) { view.body.padding(.horizontal, 5) }
      } compactLeading: {
        view.mark.frame(width: 19, height: 19).accessibilityLabel(view.info.agent)
      } compactTrailing: {
        view.clock(compact: true).accessibilityLabel(view.label)
      } minimal: {
        ZStack(alignment: .bottomTrailing) {
          view.mark.frame(width: 17, height: 17)
          if view.waiting { Circle().fill(amber).frame(width: 6, height: 6) }
        }.accessibilityElement(children: .ignore).accessibilityLabel(view.info.agent + ", " + view.label)
      }
      .widgetURL(view.info.link()).keylineTint(view.color)
    }
  }
}
