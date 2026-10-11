import FluidAudio
import Foundation

/// Turn-taking between the user and the agent.
///
/// The user holds the floor: speech pauses the agent's voice, and a turn
/// that transcribes to words interrupts the agent, while one that does not
/// lets it continue.
actor Conversation {
  private let agent: Agent
  private let session: String
  private let speaker: Speaker
  private let asr: AsrManager
  private let trace: Trace

  /// The agent's turn in progress.
  private var reply: Task<Void, Never>?
  /// Counts the agent's turns, so that a cancelled one can't touch its successor.
  private var turn = 0
  /// Whether updates belong to the current turn. Off while a cancelled one winds down.
  private var accepting = false
  private var sentences = Sentences()
  /// Whether the current turn has produced text, or announced its thinking.
  private var replied = false
  private var cued = false

  /// Thinking longer than this, with nothing said yet, is announced.
  private static let thinkingCueDelay: Duration = .seconds(1.5)

  init(agent: Agent, session: String, speaker: Speaker, asr: AsrManager, trace: Trace) {
    self.agent = agent
    self.session = session
    self.speaker = speaker
    self.asr = asr
    self.trace = trace
  }

  func userStarted() async {
    await speaker.pause()
  }

  func userEnded(_ samples: [Float]) async {
    guard !samples.isEmpty else {
      await speaker.resume()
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
    if text.isEmpty {
      await speaker.resume()
    } else {
      await say(text)
    }
  }

  /// Hands a user turn to the agent, interrupting the agent's turn if it is
  /// still going or still being spoken.
  func say(_ text: String) async {
    let (heard, cut) = await speaker.stop()
    let previous = reply
    let message =
      cut || previous != nil ? "[interrupted; the user heard: \"\(heard)\"]\n" + text : text
    turn += 1
    let turn = turn
    accepting = false
    print("\nyou: \(text)\n")
    // The agent takes one prompt at a time, so the new one waits for the
    // cancelled one to wind down.
    reply = Task {
      if let previous {
        trace("cancel.sent")
        await agent.cancel(session: session)
        await previous.value
      }
      guard turn == self.turn else { return }
      accepting = true
      sentences = Sentences()
      replied = false
      cued = false
      trace("prompt.sent", ["turn": .number(Double(turn)), "text": .string(message)])
      do {
        let reason = try await agent.prompt(session: session, text: message)
        trace(
          "prompt.done",
          ["turn": .number(Double(turn)), "stopReason": reason.map(JSON.string) ?? nil])
      } catch {
        trace("prompt.done", ["turn": .number(Double(turn)), "error": .string("\(error)")])
        log("prompt failed: \(error)")
      }
      await finished(turn)
    }
  }

  /// Returns once the agent's turn is over and spoken.
  func drain() async {
    await reply?.value
    await speaker.drain()
  }

  private func finished(_ turn: Int) async {
    guard turn == self.turn else { return }
    for sentence in sentences.flush() { await speaker.say(sentence) }
    print()
    reply = nil
  }

  func update(_ update: JSON) async {
    guard accepting else { return }
    switch update["sessionUpdate"]?.string {
    case "agent_message_chunk":
      guard let text = update["content"]?["text"]?.string else { return }
      if !replied { trace("agent.first_chunk", ["turn": .number(Double(turn))]) }
      replied = true
      print(text, terminator: "")
      fflush(stdout)
      for sentence in sentences.add(text) { await speaker.say(sentence) }
    case "agent_thought_chunk":
      guard !replied, !cued else { return }
      cued = true
      let turn = turn
      Task {
        try? await Task.sleep(for: Self.thinkingCueDelay)
        await cueThinking(turn)
      }
    case "tool_call":
      if let title = update["title"]?.string { log("· \(title)") }
    default:
      break
    }
  }

  private func cueThinking(_ turn: Int) async {
    guard turn == self.turn, accepting, !replied else { return }
    await speaker.say("Let me think.", isReply: false)
  }
}
