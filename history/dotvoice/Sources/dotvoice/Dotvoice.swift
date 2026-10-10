import ArgumentParser
import Foundation
import Rehearsal
import Voice

@main
struct Dotvoice: AsyncParsableCommand {
  static let configuration = CommandConfiguration(
    abstract: "Talk with an ACP agent by voice.",
    subcommands: [Talk.self, Rehearse.self, Analyze.self],
    defaultSubcommand: Talk.self)
}

/// How dotvoice runs a conversation, wherever its audio comes from.
struct ConversationOptions: ParsableArguments {
  @Option(help: "Seconds of silence that end a turn that sounds unfinished.")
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
      config: config, wait: wait, speed: speed, typed: typed, verbose: verbose)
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

  @Argument(help: "The scenario file.")
  var scenario: String

  @Argument(parsing: .postTerminator)
  var command: [String] = []

  func run() async throws {
    let fakeAgent = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
      .deletingLastPathComponent().appending(path: "fake-agent").path
    let run = try await rehearse(
      scenario: scenario, settings: conversation.settings(command: command, typed: false),
      runs: URL(fileURLWithPath: runs), fakeAgent: fakeAgent)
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
  }
}
