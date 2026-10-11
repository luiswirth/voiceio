import FluidAudio

/// Splits the microphone stream into the user's turns. Voice activity marks
/// the pauses, and through each pause the turn detector judges whether the
/// turn is over, as `patience` sets out.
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
  private let patience: Patience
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
  /// Voice activity before the last whole chunk, from which a look ahead
  /// at the input since starts.
  private var before: VadStreamState
  /// Whether the user's speech was announced by a look ahead, before the
  /// whole chunk that holds it confirmed it.
  private var announced = false
  /// The longest stretch of a pause inside a turn that the turn detector
  /// hears, so that its verdict does not depend on how long the user paused.
  private static let gap = Int(0.3 * Double(VadManager.sampleRate))

  public init(vad: VadManager, detector: TurnDetector, patience: Patience, trace: Trace) async {
    self.vad = vad
    self.detector = detector
    self.trace = trace
    var config = VadSegmentationConfig.default
    config.minSilenceDuration = Self.pause
    self.config = config
    self.patience = patience
    state = await vad.makeStreamState()
    before = state
  }

  public mutating func feed(_ samples: [Float]) async throws -> [Event] {
    pending += samples
    var events: [Event] = []
    while pending.count >= VadManager.chunkSize {
      let chunk = Array(pending.prefix(VadManager.chunkSize))
      pending.removeFirst(VadManager.chunkSize)
      recent += chunk
      let result = try await vad.processStreamingChunk(chunk, state: state, config: config)
      before = state
      state = result.state
      switch result.event?.kind {
      case .speechStart:
        trace("vad.start", ["audio": Self.seconds(result.event!.sampleIndex)])
        if start == nil {
          start = result.event!.sampleIndex
          if !announced { events.append(.started) }
        }
        announced = false
        silence = nil
      case .speechEnd:
        silence = result.event!.sampleIndex
        trace("vad.end", ["audio": Self.seconds(silence!)])
        if let event = try judge() { events.append(event) }
      case nil:
        if announced, start == nil {
          // The look ahead heard speech that its whole chunk did not: a turn
          // of no words.
          announced = false
          trace("vad.retracted")
          events.append(.ended([]))
        }
        guard let silence else { break }
        if Self.seconds(between: silence, and: offset + recent.count) >= patience.wait {
          events.append(end(reason: "wait"))
        } else if let event = try judge() {
          events.append(event)
        }
      }
      trim()
    }
    if let onset = try await lookAhead() { events.append(onset) }
    return events
  }

  /// Voice activity comes in whole chunks of 256 ms, so speech that starts
  /// in one is heard only once it is complete. Between chunks, the last
  /// chunk's worth of input is judged from the state before the last whole
  /// chunk, without keeping the result, to announce the user's speech up to
  /// a chunk sooner.
  private mutating func lookAhead() async throws -> Event? {
    guard start == nil, !announced, !state.triggered, !pending.isEmpty else { return nil }
    let window = Array((recent + pending).suffix(VadManager.chunkSize))
    guard window.count == VadManager.chunkSize else { return nil }
    let result = try await vad.processStreamingChunk(window, state: before, config: config)
    guard result.event?.kind == .speechStart else { return nil }
    announced = true
    trace("vad.onset", ["probability": .number(Double(result.probability))])
    return .started
  }

  /// Judges the turn so far, during a pause, and ends it if it sounds
  /// finished and the pause has settled.
  private mutating func judge() throws -> Event? {
    guard let silence else { return nil }
    let now = offset + recent.count
    let probability = try detector.probability(
      TurnDetector.closingSilences(in: audio(to: now), to: Self.gap))
    let paused = Self.seconds(between: silence, and: now)
    trace(
      "turn.verdict", ["probability": .number(Double(probability)), "silence": .number(paused)])
    guard paused >= patience.settle, Double(probability) > patience.confidence else { return nil }
    return end(reason: "complete")
  }

  private static func seconds(between from: Int, and to: Int) -> Double {
    Double(to - from) / Double(VadManager.sampleRate)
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
