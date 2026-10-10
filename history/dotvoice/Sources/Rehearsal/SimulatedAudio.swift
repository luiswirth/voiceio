import Foundation
import Synchronization
import Voice

/// A microphone and a speaker in software, running in real time.
///
/// The speaker behaves as the engine's player does: its playhead advances
/// with the clock while it runs, a line starts where the previous one ends
/// or else now, and pausing holds both. What it plays goes on a tape, one
/// sample per instant since the start, from which the microphone takes its
/// echo. The microphone delivers chunks the size of the engine's tap: the
/// staged user's audio, the echo and a noise floor.
///
/// Times in the trace are the trace's own; the tape and the microphone both
/// start at `origin`.
final class SimulatedAudio: Audio, Sendable {
  /// About 85 ms, as the engine's 4096-frame tap at 48 kHz.
  static let chunk = 1365

  private struct Line {
    let start: Int
    let samples: [Float]
    let played: @Sendable () -> Void
    var end: Int { start + samples.count }
  }

  private struct State {
    var origin: Double?
    var microphone: AsyncStream<[Float]>.Continuation?
    var running = true
    var playhead = 0
    var lines: [Line] = []
    /// What the speaker played, at `speechRate`, from `origin`.
    var tape: [Float] = []
    var audible = false
    /// What was audible since the last stop.
    var segment: [Float] = []
    var segments: [[Float]] = []
    /// The user's audio, at `listenRate`, from `origin`.
    var user: [Float] = []
    /// What the microphone delivered.
    var input: [Float] = []
    var random: Random
  }

  private let trace: Trace
  private let echo: Float
  /// The noise floor as an RMS amplitude.
  private let noise: Float
  private let state: Mutex<State>

  init(trace: Trace, echo: Float, noise: Float?, seed: UInt64 = 1) {
    self.trace = trace
    self.echo = echo
    self.noise = noise.map { pow(10, $0 / 20) } ?? 0
    state = Mutex(State(random: Random(seed: seed)))
  }

  // MARK: Audio

  func start(listening: Bool) throws -> AsyncStream<[Float]> {
    let (stream, continuation) = AsyncStream.makeStream(of: [Float].self)
    let origin = trace.now
    state.withLock {
      $0.origin = origin
      $0.microphone = continuation
    }
    trace.record("audio.start", at: origin)
    guard listening else {
      continuation.finish()
      return stream
    }
    Task.detached { await self.listen(from: origin) }
    return stream
  }

  func play(_ samples: [Float], played: @escaping @Sendable () -> Void) {
    update { state in
      let start = max(state.playhead, state.lines.last?.end ?? 0)
      state.lines.append(Line(start: start, samples: samples, played: played))
      return []
    }
  }

  var playhead: Int {
    var playhead = 0
    update { state in
      playhead = state.playhead
      return []
    }
    return playhead
  }

  func pause() {
    update { state in
      state.running = false
      return self.silence(&state, cause: "pause")
    }
  }

  func resume() {
    update { state in
      state.running = true
      return []
    }
  }

  /// As the engine's player, which `stop` leaves playing.
  func stop() {
    update { state in
      let ended = self.silence(&state, cause: "stop")
      let discarded = state.lines.map(\.played)
      state.lines = []
      state.playhead = 0
      state.running = true
      state.segments.append(state.segment)
      state.segment = []
      let segment = state.segments.count - 1
      return ended + [{ [trace] in trace("audio.stop", ["segment": .number(Double(segment))]) }]
        + discarded
    }
  }

  // MARK: Staging

  /// The trace time at which the audio started, once it has.
  var origin: Double? { state.withLock { $0.origin } }

  /// Mixes `samples`, at `listenRate`, into what the user says, from the
  /// trace time `time` or, if the microphone has already passed it, from the
  /// first sample it has not delivered. Returns the time it starts at.
  func say(_ samples: [Float], at time: Double) -> Double {
    state.withLock { state in
      let origin = state.origin ?? 0
      let start = max(state.input.count, Int(((time - origin) * Double(listenRate)).rounded()))
      if state.user.count < start + samples.count {
        state.user += [Float](repeating: 0, count: start + samples.count - state.user.count)
      }
      for (index, sample) in samples.enumerated() { state.user[start + index] += sample }
      return origin + Double(start) / Double(listenRate)
    }
  }

  /// Ends the microphone stream.
  func finish() {
    state.withLock { $0.microphone?.finish() }
  }

  /// The microphone's input and the speaker's output, both at `listenRate`.
  func recording() -> (input: [Float], output: [Float]) {
    let (input, tape) = state.withLock { ($0.input, $0.tape) }
    return (input, Signal.resample(tape, from: speechRate, to: listenRate))
  }

  /// What was audible between consecutive stops, the last one included,
  /// at `speechRate`.
  func playedSegments() -> [[Float]] {
    state.withLock { $0.segments + [$0.segment] }
  }

  // MARK: Internals

  /// Delivers the microphone's chunks in real time until it is finished.
  private func listen(from origin: Double) async {
    var delivered = 0
    while true {
      let due = origin + Double(delivered + Self.chunk) / Double(listenRate)
      let wait = due - trace.now
      if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
      var finished = false
      update { state in
        guard let microphone = state.microphone else { return [] }
        let samples = self.capture(&state, from: delivered, count: Self.chunk)
        state.input += samples
        if case .terminated = microphone.yield(samples) { finished = true }
        return []
      }
      if finished { return }
      delivered += Self.chunk
    }
  }

  /// The microphone's signal over `count` samples from `from`.
  private func capture(_ state: inout State, from: Int, count: Int) -> [Float] {
    var samples = [Float](repeating: 0, count: count)
    for index in 0..<count {
      let position = from + index
      var sample = position < state.user.count ? state.user[position] : 0
      if echo > 0 {
        // The tape at `speechRate`, read at a fractional position.
        let exact = Double(position) * Double(speechRate) / Double(listenRate)
        let lower = Int(exact)
        let fraction = Float(exact - Double(lower))
        if lower + 1 < state.tape.count {
          sample += echo * (state.tape[lower] * (1 - fraction) + state.tape[lower + 1] * fraction)
        }
      }
      if noise > 0 { sample += noise * state.random.gaussian() }
      samples[index] = sample
    }
    return samples
  }

  /// Brings the speaker up to now, applies `change`, and then runs, outside
  /// the lock, the callbacks and trace records both produced.
  private func update(_ change: (inout State) -> [@Sendable () -> Void]) {
    let now = trace.now
    let work = state.withLock { state -> [@Sendable () -> Void] in
      guard let origin = state.origin else { return change(&state) }
      let rendered = render(&state, to: Int(((now - origin) * Double(speechRate)).rounded()))
      return rendered + change(&state)
    }
    for item in work { item() }
  }

  /// Plays the speaker up to the tape position `to`.
  private func render(_ state: inout State, to: Int) -> [@Sendable () -> Void] {
    let count = to - state.tape.count
    guard count > 0, let origin = state.origin else { return [] }
    var work: [@Sendable () -> Void] = []
    guard state.running else {
      state.tape += [Float](repeating: 0, count: count)
      return work
    }
    let from = state.playhead
    var output = [Float](repeating: 0, count: count)
    // Walk the audible and silent stretches in order, noting each change.
    var cursor = from
    func mark(_ audible: Bool, at position: Int) {
      guard audible != state.audible else { return }
      state.audible = audible
      let time = origin + Double(state.tape.count + position - from) / Double(speechRate)
      let name = audible ? "voice.start" : "voice.end"
      work.append { [trace] in trace.record(name, at: time, audible ? [:] : ["cause": "drained"]) }
    }
    for line in state.lines where line.end > from && line.start < from + count {
      let start = max(line.start, from)
      let end = min(line.end, from + count)
      if start > cursor { mark(false, at: cursor) }
      mark(true, at: start)
      for position in start..<end {
        output[position - from] = line.samples[position - line.start]
      }
      state.segment += line.samples[(start - line.start)..<(end - line.start)]
      cursor = end
    }
    if cursor < from + count { mark(false, at: cursor) }
    while let line = state.lines.first, line.end <= from + count {
      state.lines.removeFirst()
      work.append(line.played)
    }
    state.playhead += count
    state.tape += output
    return work
  }

  /// Marks the voice silent from now on, if it was audible.
  private func silence(_ state: inout State, cause: String) -> [@Sendable () -> Void] {
    guard state.audible, let origin = state.origin else { return [] }
    state.audible = false
    let time = origin + Double(state.tape.count) / Double(speechRate)
    return [{ [trace] in trace.record("voice.end", at: time, ["cause": .string(cause)]) }]
  }
}
