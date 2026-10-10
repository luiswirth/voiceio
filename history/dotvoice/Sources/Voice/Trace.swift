import Foundation
import Synchronization

/// A timestamped record of what happens in a conversation, for measuring it
/// afterwards: one JSON object per line, its time in seconds on a monotonic
/// clock that starts with the trace. Observers see each event as it is
/// recorded.
public final class Trace: Sendable {
  public struct Event: Sendable {
    public let time: Double
    public let name: String
    public let fields: [String: JSON]
  }

  private struct State {
    var file: FileHandle?
    var observers: [@Sendable (Event) -> Void] = []
  }

  private let start = ContinuousClock.now
  private let clock: (@Sendable () -> Double)?
  private let state: Mutex<State>

  /// A trace written to `url`, or kept nowhere if nil. Its time is
  /// `clock`'s, if given, such as the position in audio fed faster than
  /// real time.
  public init(writingTo url: URL? = nil, clock: (@Sendable () -> Double)? = nil) throws {
    self.clock = clock
    var file: FileHandle?
    if let url {
      FileManager.default.createFile(atPath: url.path, contents: nil)
      file = try FileHandle(forWritingTo: url)
    }
    state = Mutex(State(file: file))
  }

  /// Seconds since the trace started.
  public var now: Double {
    if let clock { return clock() }
    let elapsed = ContinuousClock.now - start
    return Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) * 1e-18
  }

  public func callAsFunction(_ name: String, _ fields: [String: JSON] = [:]) {
    record(name, at: now, fields)
  }

  /// Records an event at a time of its own, such as one known in advance.
  public func record(_ name: String, at time: Double, _ fields: [String: JSON] = [:]) {
    let event = Event(time: time, name: name, fields: fields)
    var line = Data("{\"t\":\(String(format: "%.4f", time)),\"event\":".utf8)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    line += (try? encoder.encode(name)) ?? Data()
    if !fields.isEmpty, let rest = try? encoder.encode(JSON.object(fields)) {
      line += Data(",".utf8) + rest.dropFirst()
    } else {
      line += Data("}".utf8)
    }
    line.append(0x0A)
    let observers = state.withLock { state in
      try? state.file?.write(contentsOf: line)
      return state.observers
    }
    for observer in observers { observer(event) }
  }

  public func observe(_ observer: @escaping @Sendable (Event) -> Void) {
    state.withLock { $0.observers.append(observer) }
  }
}
