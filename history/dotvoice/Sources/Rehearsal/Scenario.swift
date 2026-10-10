import Foundation

/// A staged situation: what the simulated user says and when, and how the
/// microphone hears it. The fake agent reads its script from the same file,
/// under `agent`.
struct Scenario: Decodable {
  struct Voice: Decodable {
    /// A Kokoro voice.
    var name = "am_michael"
    var speed: Float = 1
    /// Whether the phrases of a turn are cut from one utterance, sounding
    /// broken off, or spoken apart, each sounding complete.
    var together = false
  }

  struct Microphone: Decodable {
    /// How much of the speaker leaks into the microphone, as a gain.
    var echo: Float = 0
    /// The level of a white noise floor, in dBFS RMS, or none.
    var noise: Float?
  }

  /// One intended user turn, or a sound that is not a turn.
  struct Step: Decodable {
    enum Kind {
      /// Phrases, with the pauses between them in seconds.
      case turn([Part])
      /// Speech that acknowledges without taking the turn, such as "mhm".
      case backchannel(String)
      case cough(seconds: Double)
      /// A recorded turn, labeled finished or not.
      case recording(URL, finished: Bool)
    }

    enum Part: Decodable {
      case phrase(String)
      case pause(Double)

      init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let seconds = try? container.decode(Double.self) {
          self = .pause(seconds)
        } else {
          self = .phrase(try container.decode(String.self))
        }
      }
    }

    let kind: Kind
    /// The event the step waits for: `previous`, the end of the previous
    /// step's audio, or a trace event after it, such as `voice.start`.
    /// `voice.end` waits for the voice to stay silent for the delay.
    let after: String
    /// Seconds from that event to the step's start.
    let delay: Double

    private enum Keys: String, CodingKey {
      case turn, backchannel, cough, recording, finished, after, delay
    }

    init(from decoder: Decoder) throws {
      let container = try decoder.container(keyedBy: Keys.self)
      if let parts = try container.decodeIfPresent([Part].self, forKey: .turn) {
        kind = .turn(parts)
      } else if let text = try container.decodeIfPresent(String.self, forKey: .backchannel) {
        kind = .backchannel(text)
      } else if let seconds = try container.decodeIfPresent(Double.self, forKey: .cough) {
        kind = .cough(seconds: seconds)
      } else if let path = try container.decodeIfPresent(String.self, forKey: .recording) {
        // Relative to the scenario's file.
        let directory = decoder.userInfo[.scenarioDirectory] as? URL
        kind = .recording(
          URL(fileURLWithPath: path, relativeTo: directory),
          finished: try container.decodeIfPresent(Bool.self, forKey: .finished) ?? true)
      } else {
        throw DecodingError.dataCorrupted(
          .init(
            codingPath: decoder.codingPath,
            debugDescription: "a step is a turn, a backchannel, a cough or a recording"))
      }
      after = try container.decodeIfPresent(String.self, forKey: .after) ?? "previous"
      delay =
        try container.decodeIfPresent(Double.self, forKey: .delay) ?? (after == "previous" ? 1 : 0)
    }

    var label: String {
      switch kind {
      case .turn: "turn"
      case .backchannel: "backchannel"
      case .cough: "cough"
      case .recording(_, let finished): finished ? "turn" : "unfinished"
      }
    }
  }

  var user = Voice()
  var microphone = Microphone()
  var steps: [Step]
  /// Seconds of quiet after the last step that end the run.
  var tail: Double?
  /// Seconds after which the run ends regardless.
  var timeout: Double = 120

  private enum Keys: String, CodingKey { case user, microphone, steps, tail, timeout }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: Keys.self)
    user = try container.decodeIfPresent(Voice.self, forKey: .user) ?? Voice()
    microphone = try container.decodeIfPresent(Microphone.self, forKey: .microphone) ?? Microphone()
    steps = try container.decode([Step].self, forKey: .steps)
    tail = try container.decodeIfPresent(Double.self, forKey: .tail)
    timeout = try container.decodeIfPresent(Double.self, forKey: .timeout) ?? 120
  }
}

extension Scenario.Voice {
  private enum Keys: String, CodingKey { case name, speed, together }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: Keys.self)
    name = try container.decodeIfPresent(String.self, forKey: .name) ?? "am_michael"
    speed = try container.decodeIfPresent(Float.self, forKey: .speed) ?? 1
    together = try container.decodeIfPresent(Bool.self, forKey: .together) ?? false
  }
}

extension Scenario.Microphone {
  private enum Keys: String, CodingKey { case echo, noise }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: Keys.self)
    echo = try container.decodeIfPresent(Float.self, forKey: .echo) ?? 0
    noise = try container.decodeIfPresent(Float.self, forKey: .noise)
  }
}

extension CodingUserInfoKey {
  /// The directory of the scenario's file, as a URL.
  static let scenarioDirectory = CodingUserInfoKey(rawValue: "scenarioDirectory")!
}
