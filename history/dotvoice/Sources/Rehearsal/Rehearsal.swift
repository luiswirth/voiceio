import FluidAudio
import Foundation
import Voice

/// Runs a conversation against a staged scenario, in real time, with the
/// audio ends simulated, and leaves in a new directory under `runs` its
/// trace (`trace.jsonl`) and a recording (`audio.wav`: the microphone left,
/// the speaker right). Without an agent command in `settings`, the agent is
/// `fakeAgent`, scripted by the scenario. Returns the run's directory.
public func rehearse(
  scenario path: String, settings: Settings, runs: URL, fakeAgent: String
) async throws -> URL {
  let url = URL(fileURLWithPath: path)
  let scenario = try JSONDecoder().decode(Scenario.self, from: Data(contentsOf: url))
  let name = url.deletingPathExtension().lastPathComponent
  let stamp = Date().formatted(
    .iso8601.year().month().day().time(includingFractionalSeconds: false)
  )
  .replacingOccurrences(of: ":", with: "")
  let run = runs.appending(path: "\(stamp)-\(name)")
  try FileManager.default.createDirectory(at: run, withIntermediateDirectories: true)

  var settings = settings
  if settings.command.isEmpty {
    settings.command = [fakeAgent, url.path, "--log", run.appending(path: "agent.jsonl").path]
  }
  settings.typed = false

  AppLogger.minimumLevel = settings.verbose ? .info : .warning
  status("rendering the user's speech")
  let takes = try await Stage.rehearse(scenario)
  let trace = try Trace(writingTo: run.appending(path: "trace.jsonl"))
  trace(
    "run",
    [
      "scenario": .string(name), "agent": .array(settings.command.map(JSON.string)),
      "wait": .number(settings.wait), "speed": .number(Double(settings.speed)),
      "voice": .string(scenario.user.name),
      "echo": .number(Double(scenario.microphone.echo)),
      "noise": scenario.microphone.noise.map { .number(Double($0)) } ?? nil,
    ])
  let audio = SimulatedAudio(
    trace: trace, echo: scenario.microphone.echo, noise: scenario.microphone.noise)
  let stage = Stage(takes: takes, audio: audio, trace: trace)

  let conversation = Task { [settings] in try await converse(settings, audio: audio, trace: trace) }
  let timedOut = await stage.perform(
    tail: scenario.tail ?? settings.wait + 2, timeout: scenario.timeout)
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

func status(_ message: String) {
  FileHandle.standardError.write(Data("rehearsal: \(message)\n".utf8))
}
