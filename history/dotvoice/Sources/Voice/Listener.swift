import FluidAudio

/// Splits the microphone stream into the user's turns. Voice activity marks
/// the pauses, and at each pause the turn detector decides whether the turn
/// is over; a turn it judges unfinished ends after `wait` of silence.
public struct Listener {
  public enum Event: Sendable {
    case started
    /// The turn's audio, from its first speech to its last.
    case ended([Float])
  }

  /// The silence that counts as a pause.
  private static let pause = 0.2

  private let vad: VadManager
  private let detector: TurnDetector
  private let trace: Trace
  private let config: VadSegmentationConfig
  private let wait: Int
  private var state: VadStreamState
  /// Input not yet filling a whole VAD chunk.
  private var pending: [Float] = []
  /// Recent input, starting at the absolute sample `offset`.
  private var recent: [Float] = []
  private var offset = 0
  /// Where the turn in progress starts, if one is.
  private var start: Int?
  /// Where its speech last ended, while the user is silent.
  private var silence: Int?
  /// The longest stretch of a pause inside a turn that the turn detector
  /// hears, so that its verdict does not depend on how long the user paused.
  private static let gap = Int(0.3 * Double(VadManager.sampleRate))

  public init(vad: VadManager, detector: TurnDetector, wait: Double, trace: Trace) async {
    self.vad = vad
    self.detector = detector
    self.trace = trace
    var config = VadSegmentationConfig.default
    config.minSilenceDuration = Self.pause
    self.config = config
    self.wait = Int(wait * Double(VadManager.sampleRate))
    state = await vad.makeStreamState()
  }

  public mutating func feed(_ samples: [Float]) async throws -> [Event] {
    pending += samples
    var events: [Event] = []
    while pending.count >= VadManager.chunkSize {
      let chunk = Array(pending.prefix(VadManager.chunkSize))
      pending.removeFirst(VadManager.chunkSize)
      recent += chunk
      let result = try await vad.processStreamingChunk(chunk, state: state, config: config)
      state = result.state
      switch result.event?.kind {
      case .speechStart:
        trace("vad.start", ["audio": Self.seconds(result.event!.sampleIndex)])
        if start == nil {
          start = result.event!.sampleIndex
          events.append(.started)
        }
        silence = nil
      case .speechEnd:
        silence = result.event!.sampleIndex
        trace("vad.end", ["audio": Self.seconds(silence!)])
        let probability = try detector.probability(
          TurnDetector.closingSilences(in: audio(to: offset + recent.count), to: Self.gap))
        trace("turn.verdict", ["probability": .number(Double(probability))])
        if probability > 0.5 {
          events.append(end(reason: "complete"))
        }
      case nil:
        if let silence, offset + recent.count - silence >= wait {
          events.append(end(reason: "wait"))
        }
      }
      trim()
    }
    return events
  }

  /// The turn's audio up to the absolute sample `to`.
  private func audio(to: Int) -> [Float] {
    audio(from: start ?? offset, to: to)
  }

  private func audio(from: Int, to: Int) -> [Float] {
    let from = min(recent.count, max(0, from - offset))
    return Array(recent[from..<min(recent.count, max(from, to - offset))])
  }

  private mutating func end(reason: String) -> Event {
    let to = silence ?? offset + recent.count
    trace(
      "turn.end",
      ["reason": .string(reason), "start": Self.seconds(start ?? offset), "end": Self.seconds(to)])
    let turn = audio(to: to)
    start = nil
    silence = nil
    return .ended(turn)
  }

  /// The time of a sample since the microphone started.
  private static func seconds(_ sample: Int) -> JSON {
    .number(Double(sample) / Double(VadManager.sampleRate))
  }

  /// Keeps the turn in progress, or else one second for the padding
  /// before the next one.
  private mutating func trim() {
    let keepFrom = start ?? (offset + recent.count - VadManager.sampleRate)
    let drop = keepFrom - offset
    guard drop > 0 else { return }
    recent.removeFirst(drop)
    offset += drop
  }
}
