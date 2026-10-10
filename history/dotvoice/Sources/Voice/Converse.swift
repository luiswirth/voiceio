import FluidAudio
import Foundation

/// When the user's turn ends: once a pause has lasted `settle`, as soon as
/// the turn detector's probability that the turn is finished exceeds
/// `confidence`, and otherwise once the pause has lasted `wait`.
public struct Patience: Sendable {
  public var settle: Double
  public var confidence: Double
  public var wait: Double

  public init(settle: Double, confidence: Double, wait: Double) {
    self.settle = settle
    self.confidence = confidence
    self.wait = wait
  }
}

/// How a conversation is set up.
public struct Settings: Sendable {
  /// The agent command, an ACP agent on stdin and stdout.
  public var command: [String]
  /// Appended to the agent's system prompt; the bundled voice prompt if nil.
  public var instructions: String?
  /// Agent config options to set, as ACP `configId` and value.
  public var config: [(String, String)]
  public var patience: Patience
  public var speed: Float
  /// Take turns as lines from stdin instead of the microphone.
  public var typed: Bool
  public var verbose: Bool

  public init(
    command: [String], instructions: String?, config: [(String, String)], patience: Patience,
    speed: Float,
    typed: Bool, verbose: Bool
  ) {
    self.command = command
    self.instructions = instructions
    self.config = config
    self.patience = patience
    self.speed = speed
    self.typed = typed
    self.verbose = verbose
  }
}

/// Runs a conversation with the agent through `audio` until the agent exits,
/// or until the microphone or the typed input ends.
public func converse(_ settings: Settings, audio: any Audio, trace: Trace) async throws {
  let instructions =
    try settings.instructions
    ?? String(
      contentsOf: Bundle.module.url(forResource: "voice-prompt", withExtension: "md")!,
      encoding: .utf8)

  AppLogger.minimumLevel = settings.verbose ? .info : .warning
  log("loading models")
  let tts = KokoroAneManager()
  try await tts.initialize()
  let asr = AsrManager(models: try await AsrModels.downloadAndLoad(version: .v3))
  let vad = try await VadManager()
  let detector = try await TurnDetector()
  let speaker = Speaker(audio: audio, tts: tts, speed: settings.speed, trace: trace)

  let agent = try Agent(command: settings.command, verbose: settings.verbose)
  // The group waits for the agent to exit, so the agent is ended on the way out.
  do {
    try await withThrowingTaskGroup(of: Void.self) { group in
      group.addTask { try await agent.run() }
      let session = try await agent.open(
        cwd: FileManager.default.currentDirectoryPath, instructions: instructions,
        config: settings.config)
      // The microphone opens only once the agent is ready, so that nothing
      // said before is held back and then heard all at once.
      let microphone = try audio.start(listening: !settings.typed)
      let conversation = Conversation(
        agent: agent, session: session, speaker: speaker, asr: asr, trace: trace)
      group.addTask {
        for await update in agent.updates { await conversation.update(update) }
      }
      if settings.typed {
        group.addTask {
          while let line = readLine() {
            if !line.isEmpty { await conversation.say(line) }
          }
          await conversation.drain()
        }
      } else {
        group.addTask {
          var listener = await Listener(
            vad: vad, detector: detector, patience: settings.patience, trace: trace)
          for await samples in microphone {
            for event in try await listener.feed(samples) {
              switch event {
              case .started: await conversation.userStarted()
              case .ended(let utterance): await conversation.userEnded(utterance)
              }
            }
          }
        }
      }
      log("listening")
      trace("listening")
      try await group.next()
      group.cancelAll()
      await agent.terminate()
    }
  } catch {
    await agent.terminate()
    throw error
  }
}
