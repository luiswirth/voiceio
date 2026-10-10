import Foundation
import Voice

/// Reads a rehearsal's trace back: a readable timeline, and per-step metrics
/// that set what dotvoice did against what the simulated user meant.
public struct Analysis {
  struct Event {
    let time: Double
    let name: String
    let fields: [String: JSON]

    subscript(key: String) -> JSON? { fields[key] }
  }

  /// What one step of the scenario came to.
  public struct Row {
    public var scenario: String
    public var step: String
    public var kind: String
    public var text: String
    /// Turns that ended while the user was still inside this intended turn.
    public var cutoffs = 0
    /// Whether one detected turn covered this and an earlier intended turn.
    public var merged = false
    /// From the end of the user's speech to the turn ending.
    public var endLatency: Double?
    /// What ended the turn: the turn detector, or the wait.
    public var endReason: String?
    /// The turn detector's probabilities at each pause, in order.
    public var verdicts: [Double] = []
    /// From the end of the user's speech to the agent's first audible sample.
    public var responseLatency: Double?
    /// From the user's onset to the agent's voice going silent, when the
    /// agent was speaking at the onset.
    public var pauseLatency: Double?
    /// Whether the agent's turn was cancelled or its speech cut.
    public var interrupted: Bool?
    /// What a sound that is not a turn did to the agent's voice.
    public var effect: String?
    /// The marker's heard text against what was actually played.
    public var heard: String?
  }

  let scenario: String
  let events: [Event]
  let origin: Double

  public init(trace url: URL) throws {
    let text = try String(contentsOf: url, encoding: .utf8)
    var events: [Event] = []
    for line in text.split(separator: "\n") {
      guard case .object(var fields) = try JSONDecoder().decode(JSON.self, from: Data(line.utf8)),
        let time = fields.removeValue(forKey: "t")?.number,
        let name = fields.removeValue(forKey: "event")?.string
      else { continue }
      events.append(Event(time: time, name: name, fields: fields))
    }
    // Ground truth is recorded ahead of time; a stable sort keeps the rest in order.
    self.events = events.enumerated().sorted {
      ($0.element.time, $0.offset) < ($1.element.time, $1.offset)
    }
    .map(\.element)
    scenario = events.first { $0.name == "run" }?["scenario"]?.string ?? url.lastPathComponent
    origin = events.first { $0.name == "audio.start" }?.time ?? 0
  }

  // MARK: Timeline

  public func timeline() -> String {
    events.map { event in
      let time = String(format: "%8.3f", event.time - origin)
      let fields = event.fields.sorted { $0.key < $1.key }.map { key, value in
        "\(key)=\(Self.show(value, key: key, origin: origin))"
      }
      return ([time, event.name.padding(toLength: 18, withPad: " ", startingAt: 0)] + fields)
        .joined(separator: " ")
    }.joined(separator: "\n")
  }

  private static func show(_ value: JSON, key: String, origin: Double) -> String {
    switch value {
    case .string(let text):
      let line = text.replacingOccurrences(of: "\n", with: " ")
      return "\"" + (line.count > 90 ? line.prefix(87) + "…" : line) + "\""
    case .number(let number):
      if key == "from" || key == "to", number > origin {
        return String(format: "%.3f", number - origin)
      }
      return number == number.rounded() ? String(Int(number)) : String(format: "%.3f", number)
    case .bool(let flag): return String(flag)
    case .null: return "null"
    default:
      let data = (try? JSONEncoder().encode(value)) ?? Data()
      return String(decoding: data, as: UTF8.self)
    }
  }

  // MARK: Metrics

  private struct Step {
    let index: Int
    let kind: String
    let text: String
    let from: Double
    let to: Double
  }

  private struct Turn {
    /// When it was decided.
    let time: Double
    let from: Double
    let to: Double
    let reason: String
  }

  public func rows() -> [Row] {
    let steps = events.filter { $0.name == "user.step" }.map {
      Step(
        index: $0["step"]?.int ?? 0, kind: $0["kind"]?.string ?? "", text: $0["text"]?.string ?? "",
        from: $0["from"]?.number ?? $0.time, to: $0["to"]?.number ?? $0.time)
    }
    // Turn spans are in microphone time, which starts at the origin.
    let turns = events.filter { $0.name == "turn.end" }.map {
      Turn(
        time: $0.time, from: origin + ($0["start"]?.number ?? 0),
        to: origin + ($0["end"]?.number ?? 0),
        reason: $0["reason"]?.string ?? "")
    }
    let slack = 0.3
    func overlaps(_ turn: Turn, _ step: Step) -> Bool {
      turn.from < step.to + slack && turn.to > step.from - slack
    }

    var rows: [Row] = []
    for (position, step) in steps.enumerated() {
      let next = position + 1 < steps.count ? steps[position + 1].from : .infinity
      var row = Row(
        scenario: scenario, step: String(step.index), kind: step.kind, text: step.text)
      let speaking = audible(at: step.from)
      if speaking {
        // Only a pause or a stop soon after the onset is the user's doing.
        let silenced = events.first {
          $0.name == "voice.end" && $0["cause"]?.string != "drained" && $0.time > step.from
            && $0.time < min(next, step.to + 2)
        }
        row.pauseLatency = silenced.map { $0.time - step.from }
      }
      let window = events.filter { $0.time > step.from && $0.time < next }
      let cut = window.contains {
        $0.name == "cancel.sent"
          || ($0.name == "prompt.sent" && $0["text"]?.string?.hasPrefix("[interrupted") == true)
      }
      if step.kind == "turn" || step.kind == "unfinished" {
        row.cutoffs = turns.count { $0.time > step.from && $0.time < step.to }
        row.merged = turns.contains { turn in
          overlaps(turn, step)
            && steps[..<position].contains { $0.kind == "turn" && overlaps(turn, $0) }
        }
        if let end = turns.first(where: { $0.time >= step.to && $0.from < step.to + slack }) {
          row.endLatency = end.time - step.to
          row.endReason = end.reason
          // An unfinished turn should end only by the wait.
          if step.kind == "unfinished", end.reason != "wait" { row.cutoffs += 1 }
          row.responseLatency = first("voice.start", after: end.time).map { $0.time - step.to }
        }
        row.verdicts = window.filter { $0.name == "turn.verdict" }.compactMap {
          $0["probability"]?.number
        }
        if speaking { row.interrupted = cut }
        row.heard = heard(in: window)
      } else {
        let resumed = first("voice.start", after: step.from).map { $0.time < next } ?? false
        row.effect =
          if cut {
            "cut the agent"
          } else if !speaking {
            "agent silent"
          } else if row.pauseLatency != nil {
            resumed ? "paused, resumed" : "paused, not resumed"
          } else {
            "none"
          }
        let heardAs = turns.filter { overlaps($0, step) }.compactMap { turn in
          events.first { $0.name == "transcript" && $0.time >= turn.time }?["text"]?.string
        }
        if !heardAs.isEmpty { row.effect! += " (heard as \"\(heardAs.joined(separator: " | "))\")" }
      }
      rows.append(row)
    }

    // Turns that match no intended step, such as the agent's own echo.
    let phantoms = turns.filter { turn in !steps.contains { overlaps(turn, $0) } }.map { turn in
      events.first { $0.name == "transcript" && $0.time >= turn.time }?["text"]?.string ?? ""
    }
    if !phantoms.isEmpty {
      var row = Row(
        scenario: scenario, step: "–", kind: "phantom ×\(phantoms.count)",
        text: phantoms.first { !$0.isEmpty } ?? "")
      row.effect = "\(phantoms.count { !$0.isEmpty }) prompted the agent"
      rows.append(row)
    }
    if events.contains(where: { $0.name == "run.end" && $0["timedOut"]?.bool == true }) {
      var row = Row(scenario: scenario, step: "–", kind: "run", text: "")
      row.effect = "timed out"
      rows.append(row)
    }
    return rows
  }

  private func first(_ name: String, after time: Double) -> Event? {
    events.first { $0.name == name && $0.time > time }
  }

  private func audible(at time: Double) -> Bool {
    events.last { ($0.name == "voice.start" || $0.name == "voice.end") && $0.time <= time }?.name
      == "voice.start"
  }

  /// The marker of the prompt in `window` against what the stop before it
  /// had actually played, in words.
  private func heard(in window: [Event]) -> String? {
    guard let prompt = window.first(where: { $0.name == "prompt.sent" }),
      let text = prompt["text"]?.string, text.hasPrefix("[interrupted; the user heard: \""),
      let close = text.range(of: "\"]\n")
    else { return nil }
    let marker = String(text[text.index(text.startIndex, offsetBy: 30)..<close.lowerBound])
    guard let stop = events.last(where: { $0.name == "audio.stop" && $0.time <= prompt.time }),
      let segment = stop["segment"]?.int
    else { return nil }
    let played =
      events.first { $0.name == "played" && $0["segment"]?.int == segment }?["text"]?.string ?? ""
    let claimed = Self.words(marker)
    let actual = Self.words(played)
    let tail = { (words: [String]) in words.suffix(3).joined(separator: " ") }
    return "\(claimed.count - actual.count >= 0 ? "+" : "")\(claimed.count - actual.count) words"
      + " (claimed …\(tail(claimed)), played …\(tail(actual)))"
  }

  static func words(_ text: String) -> [String] {
    text.lowercased().split { !$0.isLetter && !$0.isNumber && $0 != "'" }.map(String.init)
  }

  // MARK: Report

  public static func table(_ rows: [Row]) -> String {
    func seconds(_ value: Double?) -> String { value.map { String(format: "%.2f", $0) } ?? "" }
    var lines = [
      "| scenario | step | kind | verdicts | cut-offs | merged | end | response | pause | interrupted | effect | heard |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for row in rows {
      let cells = [
        row.scenario, row.step, row.kind,
        row.verdicts.map { String(format: "%.2f", $0) }.joined(separator: " "),
        row.kind == "turn" || row.kind == "unfinished" ? String(row.cutoffs) : "",
        row.merged ? "yes" : "",
        seconds(row.endLatency) + (row.endReason == "wait" ? " (wait)" : ""),
        seconds(row.responseLatency),
        seconds(row.pauseLatency), row.interrupted.map { $0 ? "yes" : "no" } ?? "",
        row.effect ?? "", row.heard ?? "",
      ]
      lines.append("| " + cells.joined(separator: " | ") + " |")
    }
    return lines.joined(separator: "\n")
  }

  /// Turn-taking over all intended turns: how many were cut off or merged,
  /// how many ended only by the wait, and the median end latency.
  public static func summary(_ rows: [Row]) -> String {
    let turns = rows.filter { $0.kind == "turn" }
    let unfinished = rows.filter { $0.kind == "unfinished" }
    let latencies = turns.compactMap(\.endLatency).sorted()
    let median = latencies.isEmpty ? Double.nan : latencies[latencies.count / 2]
    return "turns \(turns.count), cut off \(turns.count { $0.cutoffs > 0 }),"
      + " merged \(turns.count(where: \.merged)), ended by the wait \(turns.count { $0.endReason == "wait" }),"
      + " median end latency \(String(format: "%.2f", median)) s"
      + (unfinished.isEmpty
        ? "" : "; unfinished \(unfinished.count), cut off \(unfinished.count { $0.cutoffs > 0 })")
  }
}
