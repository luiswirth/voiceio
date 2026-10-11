import FluidAudio
import Foundation

/// The models that dotvoice hears and speaks with.
struct Models {
  let tts: KokoroAneManager
  let asr: AsrManager
  let vad: VadManager
  let detector: TurnDetector

  static func load(speed: Float) async throws -> Models {
    log("loading models")
    let tts = KokoroAneManager()
    try await tts.initialize()
    // The first synthesis is slow, so it happens here rather than before
    // the first spoken word.
    _ = try await tts.synthesizeDetailed(text: "Ready.", speed: speed)
    return Models(
      tts: tts, asr: AsrManager(models: try await AsrModels.downloadAndLoad(version: .v3)),
      vad: try await VadManager(), detector: try await TurnDetector())
  }
}

/// Serves dotvoice as a speech engine for a client that holds the
/// conversation itself, such as a Hivemind client: JSON lines on stdin and
/// stdout, until stdin ends, when it exits.
///
/// To the client:
/// - `{"type":"ready"}` once the models are loaded; the microphone is closed.
/// - `{"type":"speaking"}` when the user starts speaking; the voice is paused.
/// - `{"type":"partial","text":…}` while they speak: the turn so far, each
///   replacing the last. The `turn` that follows is final.
/// - `{"type":"heard","message":id,"text":…}` before a turn that cut a message:
///   what of it was played.
/// - `{"type":"turn","text":…}` for a turn that transcribes to words;
///   everything not yet played is dropped.
/// - `{"type":"listening"}` for a turn that does not; the voice resumes.
/// - `{"type":"mic","on":…}` answers each `listen`, once it took effect: whether
///   the microphone is open, which differs from what was asked if switching
///   failed, with the reason as `error`. Closing answers after the turn it
///   finished.
///
/// From the client:
/// - `{"type":"say","message":id,"text":…}` appends text to a message, spoken
///   sentence by sentence. The id is the client's.
/// - `{"type":"end","message":id}` completes a message.
/// - `{"type":"stop"}` drops everything not yet played.
/// - `{"type":"finish"}` ends the turn in progress now, as if the user had
///   paused: a `turn` or `listening` follows.
/// - `{"type":"listen","on":…}` opens or closes the microphone, closed at first.
///   Closing finishes the turn in progress, and drops what was queued to play.
public func serveEngine(patience: Patience, speed: Float, audio: any Audio, trace: Trace)
  async throws
{
  AppLogger.minimumLevel = .warning
  let models = try await Models.load(speed: speed)
  let engine = Engine(
    speaker: Speaker(audio: audio, tts: models.tts, speed: speed, trace: trace), device: audio,
    asr: models.asr, trace: trace)
  let microphone = try audio.start(listening: false)
  try await withThrowingTaskGroup(of: Void.self) { group in
    group.addTask {
      for try await line in FileHandle.standardInput.bytes.lines { await engine.receive(line) }
    }
    group.addTask {
      var listener = await Listener(
        vad: models.vad, detector: models.detector, patience: patience, trace: trace)
      var heard = 0
      for await samples in microphone {
        // Not listening, the microphone's input is dropped; listening again
        // starts from a fresh listener, with no turn left open.
        guard let epoch = await engine.hear(samples) else { continue }
        // A turn ended early starts a fresh listener too.
        if epoch != heard {
          heard = epoch
          listener = await Listener(
            vad: models.vad, detector: models.detector, patience: patience, trace: trace)
        }
        for event in try await listener.feed(samples) {
          switch event {
          case .started: await engine.userStarted(epoch: heard)
          case .ended(let utterance): await engine.userEnded(utterance, epoch: heard)
          }
        }
      }
    }
    log("listening")
    trace("engine.sent", ["type": "ready"])
    write(["type": "ready"])
    try await group.next()
    group.cancelAll()
  }
}

/// The engine's side of the floor: the user's turns go out, the messages
/// to speak come in.
actor Engine {
  private let speaker: Speaker
  /// The microphone and the speaker.
  private let device: any Audio
  private let asr: AsrManager
  private let trace: Trace
  /// The messages being spoken, each cut into sentences as it streams.
  private var messages: [String: Sentences] = [:]
  /// Messages the user cut in on, whose further text is not spoken.
  private var cut: Set<String> = []
  /// The message whose text was handed to the speaker last.
  private var current: String?

  init(speaker: Speaker, device: any Audio, asr: AsrManager, trace: Trace) {
    self.device = device
    self.speaker = speaker
    self.asr = asr
    self.trace = trace
  }

  func receive(_ line: String) async {
    guard let request = try? JSONDecoder().decode(JSON.self, from: Data(line.utf8)) else {
      log("not a JSON line: \(line)")
      return
    }
    trace("engine.received", ["line": .string(line)])
    let message = request["message"]?.string
    switch request["type"]?.string {
    case "say":
      guard let message, let text = request["text"]?.string, !cut.contains(message) else { return }
      current = message
      for sentence in messages[message, default: Sentences()].add(text) {
        await speaker.say(sentence)
      }
    case "end":
      guard let message else { return }
      if cut.remove(message) != nil { return }
      current = message
      var rest = messages.removeValue(forKey: message) ?? Sentences()
      for sentence in rest.flush() {
        await speaker.say(sentence)
      }
    case "listen":
      guard let on = request["on"]?.bool else { return }
      var failure: String?
      defer {
        var answer: [String: JSON] = ["type": "mic", "on": .bool(listening)]
        if let failure { answer["error"] = .string(failure) }
        send(answer)
      }
      guard on != listening else { return }
      do {
        try device.microphone(on: on)
      } catch {
        failure = "\(error)"
        log("cannot switch the microphone: \(error)")
        return
      }
      listening = on
      if !on {
        await finish()
        // Listening again starts from a fresh listener, with no turn left open.
        epoch += 1
        audio = []
      }
      // The engine restarted under the speaker, losing what was queued.
      _ = await speaker.stop()
      cut.formUnion(messages.keys)
      messages = [:]
    case "finish":
      await finish()
    case "stop":
      _ = await speaker.stop()
      cut.formUnion(messages.keys)
      messages = [:]
    default:
      log("unknown request: \(line)")
    }
  }

  /// What the microphone heard just before the turn in progress, or of it.
  private var audio: [Float] = []
  private var speaking = false
  /// How much of the turn's audio the last partial transcript covered.
  private var transcribed = 0
  private var partial: Task<Void, Never>?
  /// Bumped as each turn ends, so that a late partial is dropped.
  private var turns = 0
  /// Audio kept before a turn starts, since speech starts before the VAD marks it.
  private static let preroll = VadManager.sampleRate / 2
  /// New audio between partial transcripts, and the least a turn needs for one.
  private static let interval = VadManager.sampleRate * 7 / 10
  private static let shortest = VadManager.sampleRate

  private var listening = false
  /// Bumped each time a turn is ended early and each time listening stops,
  /// so that the listener starts afresh and its events of before are dropped.
  private var epoch = 0

  /// Takes the microphone's input, ahead of the listener's events for it.
  /// Returns nil while not listening, or else which stretch of listening it
  /// belongs to.
  func hear(_ samples: [Float]) -> Int? {
    guard listening else { return nil }
    defer { schedulePartial() }
    audio += samples
    return epoch
  }

  private func schedulePartial() {
    guard speaking else {
      audio = Array(audio.suffix(Self.preroll))
      return
    }
    guard partial == nil, audio.count >= Self.shortest, audio.count - transcribed >= Self.interval
    else { return }
    transcribed = audio.count
    let samples = audio
    let turn = turns
    partial = Task { await transcribePartially(samples, turn) }
  }

  private func transcribePartially(_ samples: [Float], _ turn: Int) async {
    defer { partial = nil }
    var state = TdtDecoderState.make()
    guard
      let text = try? await asr.transcribe(samples, decoderState: &state).text
        .trimmingCharacters(in: .whitespacesAndNewlines),
      !text.isEmpty, turn == turns
    else { return }
    send(["type": "partial", "text": .string(text)])
  }

  func userStarted(epoch: Int) async {
    guard epoch == self.epoch else { return }
    speaking = true
    transcribed = 0
    await speaker.pause()
    send(["type": "speaking"])
  }

  func userEnded(_ samples: [Float], epoch: Int) async {
    guard epoch == self.epoch else { return }
    await turnEnded(samples)
  }

  /// Ends the turn in progress before the listener does, with what was heard
  /// of it so far.
  private func finish() async {
    guard speaking else { return }
    epoch += 1
    await turnEnded(audio)
  }

  private func turnEnded(_ samples: [Float]) async {
    speaking = false
    turns += 1
    audio = []
    // The recognizer takes one transcription at a time.
    await partial?.value
    // A pause taken back, when the listener heard speech too early.
    guard !samples.isEmpty else {
      await speaker.resume()
      send(["type": "listening"])
      return
    }
    var state = TdtDecoderState.make()
    let began = trace.now
    let text: String
    do {
      text = try await asr.transcribe(samples, decoderState: &state).text
        .trimmingCharacters(in: .whitespacesAndNewlines)
    } catch {
      log("transcription failed: \(error)")
      text = ""
    }
    trace("transcript", ["text": .string(text), "took": .number(trace.now - began)])
    guard !text.isEmpty else {
      await speaker.resume()
      send(["type": "listening"])
      return
    }
    let (heard, unplayed) = await speaker.stop()
    if let current, unplayed || messages[current] != nil {
      send(["type": "heard", "message": .string(current), "text": .string(heard)])
    }
    cut.formUnion(messages.keys)
    messages = [:]
    send(["type": "turn", "text": .string(text)])
  }

  private func send(_ message: [String: JSON]) {
    trace("engine.sent", message)
    write(message)
  }
}

/// Writes one line to the client.
private func write(_ message: [String: JSON]) {
  var line = (try? JSONEncoder().encode(JSON.object(message))) ?? Data()
  line.append(0x0A)
  FileHandle.standardOutput.write(line)
}
