import ArgumentParser
import Foundation
import Rehearsal
import Voice

@main
struct Dotvoice: AsyncParsableCommand {
  static let configuration = CommandConfiguration(
    abstract: "Talk with an ACP agent by voice.",
    subcommands: [Talk.self, Engine.self, Rehearse.self, Analyze.self, Judge.self],
    defaultSubcommand: Talk.self)
}

/// How dotvoice runs a conversation, wherever its audio comes from.
struct ConversationOptions: ParsableArguments {
  @Option(help: "Seconds a pause lasts before the turn detector may end the turn.")
  var settle = 0.75

  @Option(
    help: "Probability of being finished above which the turn detector ends a turn; 1 never does.")
  var confidence = 0.95

  @Option(help: "Seconds of silence that end a turn the turn detector does not.")
  var wait = 3.0

  @Option(help: "Speech rate.")
  var speed: Float = 1.0

  @Option(name: .customLong("set"), help: "Set an agent config option, as key=value.")
  var options: [String] = []

  @Option(help: "File with instructions appended to the agent's system prompt.")
  var prompt: String?

  @Flag(help: "Pass the agent's stderr through.")
  var verbose = false

  func settings(command: [String], typed: Bool) throws -> Settings {
    let config = try options.map { option in
      let parts = option.split(separator: "=", maxSplits: 1).map(String.init)
      guard parts.count == 2 else { throw ValidationError("--set takes key=value, not \(option)") }
      return (parts[0], parts[1])
    }
    return Settings(
      command: command,
      instructions: try prompt.map { try String(contentsOfFile: $0, encoding: .utf8) },
      config: config, patience: Patience(settle: settle, confidence: confidence, wait: wait),
      speed: speed, typed: typed, verbose: verbose)
  }
}

struct Talk: AsyncParsableCommand {
  static let configuration = CommandConfiguration(
    abstract: "Talk through the microphone and the speaker.",
    discussion: "The agent command follows `--` and defaults to claude-agent-acp.")

  @OptionGroup var conversation: ConversationOptions

  @Flag(help: "Take turns as lines from stdin instead of the microphone.")
  var stdin = false

  @Option(help: "Write a timestamped trace of the conversation to this file, as JSON lines.")
  var trace: String?

  @Argument(parsing: .postTerminator)
  var command: [String] = []

  func run() async throws {
    try await converse(
      conversation.settings(
        command: command.isEmpty ? ["claude-agent-acp"] : command, typed: stdin),
      audio: EngineAudio(), trace: Trace(writingTo: trace.map { URL(fileURLWithPath: $0) }))
  }
}

struct Engine: AsyncParsableCommand {
  static let configuration = CommandConfiguration(
    abstract: "Serve the microphone and the speaker to a client, as JSON lines.",
    discussion: "For a client that holds the conversation itself; see `serveEngine`.")

  @OptionGroup var conversation: ConversationOptions

  @Option(help: "Write a timestamped trace of the engine to this file, as JSON lines.")
  var trace: String?

  func run() async throws {
    let settings = try conversation.settings(command: [], typed: false)
    try await serveEngine(
      patience: settings.patience, speed: settings.speed, audio: EngineAudio(),
      trace: Trace(writingTo: trace.map { URL(fileURLWithPath: $0) }))
  }
}

struct Rehearse: AsyncParsableCommand {
  static let configuration = CommandConfiguration(
    abstract: "Run a staged scenario in real time, with simulated audio.",
    discussion: """
      The agent command follows `--`; without one, a fake agent replies \
      from the scenario's script. The run goes to a new directory under \
      --runs, and its timeline and metrics are printed.
      """)

  @OptionGroup var conversation: ConversationOptions

  @Option(help: "Where runs go.")
  var runs = "runs"

  @Option(help: "The Kokoro voice of the user, instead of the scenario's.")
  var voice: String?

  @Option(help: "The speech rate of the user, instead of the scenario's.")
  var userSpeed: Float?

  @Option(help: "Whether the user's phrases are cut from one utterance (true) or spoken apart.")
  var together: Bool?

  @Flag(help: "Feed only the user's audio through turn detection, as fast as it runs.")
  var offline = false

  @Argument(help: "The scenario file.")
  var scenario: String

  @Argument(parsing: .postTerminator)
  var command: [String] = []

  func run() async throws {
    let fakeAgent = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
      .deletingLastPathComponent().appending(path: "fake-agent").path
    let settings = try conversation.settings(command: command, typed: false)
    let casting = Casting(voice: voice, speed: userSpeed, together: together)
    let run =
      offline
      ? try await listen(
        scenario: scenario, settings: settings, casting: casting, runs: URL(fileURLWithPath: runs))
      : try await rehearse(
        scenario: scenario, settings: settings, casting: casting, runs: URL(fileURLWithPath: runs),
        fakeAgent: fakeAgent)
    let analysis = try Analysis(trace: run.appending(path: "trace.jsonl"))
    let report = analysis.timeline() + "\n\n" + Analysis.table(analysis.rows()) + "\n"
    try report.write(to: run.appending(path: "report.txt"), atomically: true, encoding: .utf8)
    FileHandle.standardError.write(Data((report + "\nrun: \(run.path)\n").utf8))
  }
}

struct Analyze: AsyncParsableCommand {
  static let configuration = CommandConfiguration(
    abstract: "Print the metrics of rehearsal traces, one table for all of them.")

  @Flag(help: "Print each trace's timeline too.")
  var timeline = false

  @Argument(help: "Trace files, or run directories.")
  var traces: [String]

  func run() throws {
    var rows: [Analysis.Row] = []
    for path in traces {
      var url = URL(fileURLWithPath: path)
      if url.hasDirectoryPath || !path.hasSuffix(".jsonl") {
        url = url.appending(path: "trace.jsonl")
      }
      let analysis = try Analysis(trace: url)
      if timeline { print(analysis.timeline() + "\n") }
      rows += analysis.rows()
    }
    print(Analysis.table(rows))
    print("\n" + Analysis.summary(rows))
  }
}

struct Judge: AsyncParsableCommand {
  static let configuration = CommandConfiguration(
    abstract: "Print how finished the turn detector judges each audio file to sound.")

  @Option(help: "Seconds of silence to put into each file's quietest moment in its middle third.")
  var pause = 0.0

  @Option(help: "Cut each silence inside a turn to this many seconds before judging it.")
  var gap: Double?

  @Argument(help: "Audio files, each one turn.")
  var files: [String]

  func run() async throws {
    let probabilities = try await judge(files, pause: pause, gap: gap ?? .infinity)
    for (file, probability) in zip(files, probabilities) {
      print(String(format: "%.3f", probability), file)
    }
  }
}
