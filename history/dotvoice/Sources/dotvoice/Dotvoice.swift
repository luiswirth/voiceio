import ArgumentParser
import Foundation
import Voice

@main
struct Dotvoice: AsyncParsableCommand {
  static let configuration = CommandConfiguration(
    abstract: "Talk with an ACP agent by voice.",
    discussion: "The agent command follows `--` and defaults to claude-agent-acp.")

  @Option(help: "Seconds of silence that end a turn that sounds unfinished.")
  var wait = 3.0

  @Option(help: "Speech rate.")
  var speed: Float = 1.0

  @Option(name: .customLong("set"), help: "Set an agent config option, as key=value.")
  var options: [String] = []

  @Option(help: "File with instructions appended to the agent's system prompt.")
  var prompt: String?

  @Flag(help: "Take turns as lines from stdin instead of the microphone.")
  var stdin = false

  @Flag(help: "Pass the agent's stderr through.")
  var verbose = false

  @Argument(parsing: .postTerminator)
  var command: [String] = []

  func run() async throws {
    let config = try options.map { option in
      let parts = option.split(separator: "=", maxSplits: 1).map(String.init)
      guard parts.count == 2 else { throw ValidationError("--set takes key=value, not \(option)") }
      return (parts[0], parts[1])
    }
    try await converse(
      Settings(
        command: command.isEmpty ? ["claude-agent-acp"] : command,
        instructions: try prompt.map { try String(contentsOfFile: $0, encoding: .utf8) },
        config: config, wait: wait, speed: speed, typed: stdin, verbose: verbose))
  }
}
