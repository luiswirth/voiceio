import FluidAudio
import Foundation
import Synchronization
import Voice

/// Who speaks the user's side, overriding the scenario.
public struct Casting: Sendable {
  public var voice: String?
  public var speed: Float?
  public var together: Bool?

  public init(voice: String? = nil, speed: Float? = nil, together: Bool? = nil) {
    self.voice = voice
    self.speed = speed
    self.together = together
  }
}

/// Runs a conversation against a staged scenario, in real time, with the
/// audio ends simulated, and leaves in a new directory under `runs` its
/// trace (`trace.jsonl`) and a recording (`audio.wav`: the microphone left,
/// the speaker right). Without an agent command in `settings`, the agent is
/// `fakeAgent`, scripted by the scenario. Returns the run's directory.
public func rehearse(
  scenario path: String, settings: Settings, casting: Casting, runs: URL, fakeAgent: String
) async throws -> URL {
  let (scenario, name) = try load(path, casting: casting)
  let run = try directory(for: name, in: runs)

  var settings = settings
  if settings.command.isEmpty {
    settings.command = [fakeAgent, path, "--log", run.appending(path: "agent.jsonl").path]
  }
  settings.typed = false

  AppLogger.minimumLevel = settings.verbose ? .info : .warning
  status("rendering the user's speech")
  let takes = try await Stage.rehearse(scenario)
  let trace = try Trace(writingTo: run.appending(path: "trace.jsonl"))
  trace(
    "run",
    describe(
      scenario, name: name, settings: settings, agent: .array(settings.command.map(JSON.string))))
  let audio = SimulatedAudio(
    trace: trace, echo: scenario.microphone.echo, noise: scenario.microphone.noise)
  let stage = Stage(takes: takes, audio: audio, trace: trace)

  let conversation = Task { [settings] in try await converse(settings, audio: audio, trace: trace) }
  let performance = Task {
    await stage.perform(
      tail: scenario.tail ?? settings.patience.wait + 2, timeout: scenario.timeout)
  }
  // The conversation can end first, such as when the agent fails to start.
  Task {
    _ = await conversation.result
    performance.cancel()
  }
  let timedOut = await performance.value
  trace("run.end", ["timedOut": .bool(timedOut)])
  audio.finish()
  try await conversation.value

  status("transcribing what was played")
  let asr = AsrManager(models: try await AsrModels.downloadAndLoad(version: .v3))
  for (index, segment) in audio.playedSegments().enumerated() where !segment.isEmpty {
    var samples = Signal.resample(segment, from: speechRate, to: listenRate)
    // Too short a clip is rejected; silence pads it.
    samples += [Float](repeating: 0, count: max(0, listenRate * 2 - samples.count))
    var state = TdtDecoderState.make()
    let text = try await asr.transcribe(samples, decoderState: &state).text
    trace("played", ["segment": .number(Double(index)), "text": .string(text)])
  }

  let (input, output) = audio.recording()
  try Signal.writeWAV([input, output], rate: listenRate, to: run.appending(path: "audio.wav"))
  return run
}

/// Feeds only the user's side of a scenario through turn detection, as fast
/// as it runs, with the trace's clock at the position in the audio. Every
/// step follows the previous one by its delay, whatever its trigger, and
/// nothing answers. Leaves the trace in a new directory under `runs`, and
/// returns the directory.
public func listen(
  scenario path: String, settings: Settings, casting: Casting, runs: URL
) async throws -> URL {
  let (scenario, name) = try load(path, casting: casting)
  let run = try directory(for: name, in: runs)
  AppLogger.minimumLevel = settings.verbose ? .info : .warning
  let takes = try await Stage.rehearse(scenario)

  var track: [Float] = []
  var truth: [(Stage.Take, Int)] = []
  for take in takes {
    let start = track.count + Int(take.delay * Double(listenRate))
    truth.append((take, start))
    track += [Float](repeating: 0, count: start - track.count) + take.samples
  }
  track += [Float](repeating: 0, count: Int((settings.patience.wait + 2) * Double(listenRate)))
  var random = Random(seed: 1)
  if let level = scenario.microphone.noise {
    let amplitude = pow(10, level / 20)
    for index in track.indices { track[index] += amplitude * random.gaussian() }
  }

  let position = Mutex(0)
  let trace = try Trace(
    writingTo: run.appending(path: "trace.jsonl"),
    clock: { Double(position.withLock { $0 }) / Double(listenRate) })
  trace("run", describe(scenario, name: name, settings: settings, agent: "none: offline"))
  trace("audio.start")
  for (take, start) in truth {
    Stage.record(take, at: Double(start) / Double(listenRate), in: trace)
  }

  var listener = await Listener(
    vad: try await VadManager(), detector: try await TurnDetector(), patience: settings.patience,
    trace: trace)
  let asr = AsrManager(models: try await AsrModels.downloadAndLoad(version: .v3))
  var from = 0
  while from < track.count {
    let to = min(track.count, from + SimulatedAudio.chunk)
    position.withLock { $0 = to }
    for case .ended(let turn) in try await listener.feed(Array(track[from..<to])) {
      guard !turn.isEmpty else {
        trace("transcript", ["text": ""])
        continue
      }
      var state = TdtDecoderState.make()
      let text = try await asr.transcribe(turn, decoderState: &state).text
      trace("transcript", ["text": .string(text)])
    }
    from = to
  }
  trace("run.end", ["timedOut": false])
  try Signal.writeWAV([track], rate: listenRate, to: run.appending(path: "audio.wav"))
  return run
}

private func load(_ path: String, casting: Casting) throws -> (Scenario, String) {
  let url = URL(fileURLWithPath: path)
  let decoder = JSONDecoder()
  decoder.userInfo[.scenarioDirectory] = url.deletingLastPathComponent()
  var scenario = try decoder.decode(Scenario.self, from: Data(contentsOf: url))
  if let voice = casting.voice { scenario.user.name = voice }
  if let speed = casting.speed { scenario.user.speed = speed }
  if let together = casting.together { scenario.user.together = together }
  var name = url.deletingPathExtension().lastPathComponent
  if casting.voice != nil || casting.speed != nil || casting.together != nil {
    name +=
      "-\(scenario.user.name)-\(scenario.user.speed)"
      + (scenario.user.together ? "-together" : "")
  }
  return (scenario, name)
}

private func directory(for name: String, in runs: URL) throws -> URL {
  let stamp = Date().formatted(
    .iso8601.year().month().day().time(includingFractionalSeconds: false)
  )
  .replacingOccurrences(of: ":", with: "")
  let run = runs.appending(path: "\(stamp)-\(name)")
  try FileManager.default.createDirectory(at: run, withIntermediateDirectories: true)
  return run
}

private func describe(_ scenario: Scenario, name: String, settings: Settings, agent: JSON)
  -> [String: JSON]
{
  [
    "scenario": .string(name), "agent": agent,
    "settle": .number(settings.patience.settle),
    "confidence": .number(settings.patience.confidence), "wait": .number(settings.patience.wait),
    "speed": .number(Double(settings.speed)),
    "voice": .string(scenario.user.name), "userSpeed": .number(Double(scenario.user.speed)),
    "echo": .number(Double(scenario.microphone.echo)),
    "noise": scenario.microphone.noise.map { .number(Double($0)) } ?? nil,
  ]
}

/// How finished the turn detector judges each audio file to sound, with a
/// silence of `pause` seconds put into its quietest moment in the middle
/// third, and each silence inside then cut to `gap` seconds.
public func judge(_ paths: [String], pause: Double = 0, gap: Double = .infinity) async throws
  -> [Float]
{
  let detector = try await TurnDetector()
  return try paths.map { path in
    var samples = try Signal.read(URL(fileURLWithPath: path), rate: listenRate)
    if pause > 0 { samples = Signal.pausing(samples, for: pause, rate: listenRate) }
    if gap.isFinite {
      samples = TurnDetector.closingSilences(in: samples, to: Int(gap * Double(listenRate)))
    }
    return try detector.probability(samples)
  }
}

func status(_ message: String) {
  FileHandle.standardError.write(Data("rehearsal: \(message)\n".utf8))
}
