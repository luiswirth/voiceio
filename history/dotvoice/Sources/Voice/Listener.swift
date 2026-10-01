import FluidAudio

/// Splits the microphone stream into utterances by voice activity.
struct Listener {
  enum Event {
    case started
    /// The utterance's audio, from its start to the end of speech.
    case ended([Float])
  }

  private let vad: VadManager
  private let config: VadSegmentationConfig
  private var state: VadStreamState
  /// Input not yet filling a whole VAD chunk.
  private var pending: [Float] = []
  /// Recent input, starting at the absolute sample `offset`.
  private var recent: [Float] = []
  private var offset = 0
  /// Where the utterance in progress starts, if one is.
  private var start: Int?

  /// `wait` is the silence that ends an utterance.
  init(vad: VadManager, wait: Double) async {
    self.vad = vad
    var config = VadSegmentationConfig.default
    config.minSilenceDuration = wait
    self.config = config
    state = await vad.makeStreamState()
  }

  mutating func feed(_ samples: [Float]) async throws -> [Event] {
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
        start = result.event!.sampleIndex
        events.append(.started)
      case .speechEnd:
        let from = max(0, (start ?? offset) - offset)
        let to = min(recent.count, max(from, result.event!.sampleIndex - offset))
        events.append(.ended(Array(recent[from..<to])))
        start = nil
      case nil:
        break
      }
      trim()
    }
    return events
  }

  /// Keeps the utterance in progress, or else one second for the padding
  /// before the next one.
  private mutating func trim() {
    let keepFrom = start ?? (offset + recent.count - VadManager.sampleRate)
    let drop = keepFrom - offset
    guard drop > 0 else { return }
    recent.removeFirst(drop)
    offset += drop
  }
}
