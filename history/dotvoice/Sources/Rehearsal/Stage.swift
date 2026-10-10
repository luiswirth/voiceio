import FluidAudio
import Foundation
import Synchronization
import Voice

/// The simulated user: plays each step of a scenario into the microphone
/// once its trigger has happened, and records what it played as ground truth.
final class Stage: Sendable {
  /// A step rendered to audio at `listenRate`.
  struct Take: Sendable {
    let index: Int
    let kind: String
    let text: String
    let after: String
    let delay: Double
    let samples: [Float]
    /// Each phrase, with its first and last sample in `samples`.
    let phrases: [(text: String, from: Int, to: Int)]
  }

  private let takes: [Take]
  private let audio: SimulatedAudio
  private let trace: Trace
  private let events = Mutex<[Trace.Event]>([])

  /// Renders every step ahead of the run, so that synthesis takes no time
  /// during it.
  static func rehearse(_ scenario: Scenario) async throws -> [Take] {
    let tts = KokoroAneManager()
    try await tts.initialize(preloadVoices: [scenario.user.name])
    var random = Random(seed: 7)
    var takes: [Take] = []
    func speak(_ text: String) async throws -> [Float] {
      let samples = try await tts.synthesizeDetailed(
        text: text, voice: scenario.user.name, speed: scenario.user.speed
      ).samples
      return Signal.resample(
        Signal.trim(samples, rate: speechRate), from: speechRate, to: listenRate)
    }
    for (index, step) in scenario.steps.enumerated() {
      var samples: [Float] = []
      var phrases: [(String, Int, Int)] = []
      switch step.kind {
      case .turn(let parts):
        for part in parts {
          switch part {
          case .phrase(let text):
            let speech = try await speak(text)
            phrases.append((text, samples.count, samples.count + speech.count))
            samples += speech
          case .pause(let seconds):
            samples += [Float](repeating: 0, count: Int(seconds * Double(listenRate)))
          }
        }
      case .backchannel(let text):
        samples = try await speak(text)
        phrases.append((text, 0, samples.count))
      case .cough(let seconds):
        samples = Signal.cough(seconds: seconds, rate: listenRate, random: &random)
        phrases.append(("(cough)", 0, samples.count))
      }
      takes.append(
        Take(
          index: index, kind: step.label, text: phrases.map(\.0).joined(separator: " … "),
          after: step.after, delay: step.delay, samples: samples, phrases: phrases))
    }
    return takes
  }

  init(takes: [Take], audio: SimulatedAudio, trace: Trace) {
    self.takes = takes
    self.audio = audio
    self.trace = trace
    trace.observe { [weak self] event in self?.events.withLock { $0.append(event) } }
  }

  /// Plays the steps in order, then waits until the conversation has been
  /// quiet for `tail`, or until `timeout` has passed since the audio started.
  /// Returns whether the run ended by timing out.
  func perform(tail: Double, timeout: Double) async -> Bool {
    while audio.origin == nil { try? await Task.sleep(for: .milliseconds(10)) }
    let origin = audio.origin!
    var last = origin
    var next = 0
    while true {
      try? await Task.sleep(for: .milliseconds(10))
      let now = trace.now
      if now - origin > timeout { return true }
      let seen = events.withLock { $0 }
      if next < takes.count {
        guard let due = Self.due(takes[next], after: last, events: seen), due <= now else {
          continue
        }
        last = play(takes[next], at: due)
        next += 1
      } else if now > last, Self.quiet(seen, since: last, for: tail, now: now) {
        return false
      }
    }
  }

  private func play(_ take: Take, at time: Double) -> Double {
    let start = audio.say(take.samples, at: time)
    let rate = Double(listenRate)
    let end = start + Double(take.samples.count) / rate
    trace.record(
      "user.step", at: start,
      [
        "step": .number(Double(take.index)), "kind": .string(take.kind),
        "text": .string(take.text), "from": .number(start),
        "to": .number(start + Double(take.phrases.last?.to ?? 0) / rate),
      ])
    for phrase in take.phrases {
      trace.record(
        "user.phrase", at: start + Double(phrase.from) / rate,
        [
          "step": .number(Double(take.index)), "text": .string(phrase.text),
          "from": .number(start + Double(phrase.from) / rate),
          "to": .number(start + Double(phrase.to) / rate),
        ])
    }
    return end
  }

  /// When a step is due, if its trigger has happened.
  static func due(_ take: Take, after last: Double, events: [Trace.Event]) -> Double? {
    guard take.after != "previous" else { return last + take.delay }
    let candidates = events.filter { $0.name == take.after && $0.time >= last }
    guard take.after == "voice.end" else { return candidates.first.map { $0.time + take.delay } }
    // The voice has to stay silent for the delay.
    for candidate in candidates {
      let due = candidate.time + take.delay
      let resumed = events.contains {
        $0.name == "voice.start" && $0.time > candidate.time && $0.time <= due
      }
      if !resumed { return due }
    }
    return nil
  }

  /// Whether the conversation has settled: no prompt in flight, the voice
  /// silent, and nothing recorded for `tail` seconds.
  static func quiet(_ events: [Trace.Event], since: Double, for tail: Double, now: Double) -> Bool {
    let sent = events.count { $0.name == "prompt.sent" }
    let done = events.count { $0.name == "prompt.done" }
    let voice = events.last { $0.name == "voice.start" || $0.name == "voice.end" }
    let latest = events.filter { !$0.name.hasPrefix("user.") }.map(\.time).max() ?? since
    return sent == done && voice?.name != "voice.start" && now - max(latest, since) >= tail
  }
}
