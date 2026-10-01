import FluidAudio

/// Speaks lines in order and keeps track of how much of them was heard.
actor Speaker {
  private struct Line {
    let text: String
    let frames: Int
    let start: Int
    /// Whether it belongs to the reply, as opposed to a cue of the voice layer.
    let isReply: Bool
  }

  private let audio: Audio
  private let tts: KokoroAneManager
  private let speed: Float
  /// Lines handed to the speaker and not yet played back, in order.
  private var queue: [Line] = []
  /// Reply lines played back since the last `stop`.
  private var heard: [String] = []
  /// Reply lines handed to `say` and not yet played back.
  private var unheard = 0
  /// The last synthesis in the chain, which each new one waits for.
  private var synthesis: Task<Void, Never>?
  /// Bumped by `stop`, so that work started before it is dropped.
  private var generation = 0

  init(audio: Audio, tts: KokoroAneManager, speed: Float) {
    self.audio = audio
    self.tts = tts
    self.speed = speed
  }

  func say(_ text: String, isReply: Bool = true) {
    if isReply { unheard += 1 }
    let previous = synthesis
    let generation = generation
    synthesis = Task {
      await previous?.value
      guard generation == self.generation else { return }
      do {
        let samples = try await tts.synthesizeDetailed(text: text, speed: speed).samples
        enqueue(text, samples, isReply: isReply, generation)
      } catch {
        log("speech synthesis failed: \(error)")
        if isReply, generation == self.generation { unheard -= 1 }
      }
    }
  }

  private func enqueue(_ text: String, _ samples: [Float], isReply: Bool, _ generation: Int) {
    guard generation == self.generation, !samples.isEmpty else { return }
    // Queued behind another line, it starts where that one ends.
    let start = queue.last.map { $0.start + $0.frames } ?? audio.playhead
    queue.append(Line(text: text, frames: samples.count, start: start, isReply: isReply))
    audio.play(samples) { Task { await self.played(generation) } }
  }

  private func played(_ generation: Int) {
    guard generation == self.generation, !queue.isEmpty else { return }
    let line = queue.removeFirst()
    if line.isReply {
      heard.append(line.text)
      unheard -= 1
    }
  }

  /// Returns once everything handed to the speaker has been played.
  func drain() async {
    await synthesis?.value
    while !queue.isEmpty { try? await Task.sleep(for: .milliseconds(100)) }
  }

  func pause() { audio.pause() }

  func resume() { audio.resume() }

  /// Silences the speaker and drops everything not yet heard. Returns what
  /// was heard of the reply, cut at the playhead, and whether anything of it
  /// went unheard.
  func stop() -> (heard: String, cut: Bool) {
    let cut = unheard > 0
    var parts = heard
    if let line = queue.first, line.isReply {
      let fraction = Double(audio.playhead - line.start) / Double(line.frames)
      let words = line.text.split(separator: " ")
      let count = Int((fraction * Double(words.count)).rounded(.down))
      if count > 0 { parts.append(words.prefix(count).joined(separator: " ") + " …") }
    }
    generation += 1
    synthesis?.cancel()
    synthesis = nil
    queue = []
    heard = []
    unheard = 0
    audio.stop()
    return (parts.joined(separator: " "), cut)
  }
}
