import Foundation

/// The client side of the Agent Client Protocol: JSON-RPC 2.0 over the
/// agent's stdin and stdout, one message per line.
actor Agent {
  struct Failure: Error, CustomStringConvertible {
    let description: String
  }

  private let process = Process()
  private let input: FileHandle
  private let output: FileHandle
  private var nextID = 0
  private var pending: [Int: CheckedContinuation<JSON, Error>] = [:]
  /// Set once the agent has exited, so that no request waits for it.
  private var exited: Failure?
  private let updatesContinuation: AsyncStream<JSON>.Continuation
  /// Each `session/update`, in order.
  nonisolated let updates: AsyncStream<JSON>

  init(command: [String], verbose: Bool) throws {
    let stdin = Pipe()
    let stdout = Pipe()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    process.arguments = command
    process.standardInput = stdin
    process.standardOutput = stdout
    process.standardError = verbose ? FileHandle.standardError : FileHandle.nullDevice
    input = stdin.fileHandleForWriting
    output = stdout.fileHandleForReading
    (updates, updatesContinuation) = AsyncStream.makeStream(of: JSON.self)
    try process.run()
  }

  func terminate() {
    try? input.close()
    if process.isRunning { process.terminate() }
  }

  /// Reads the agent's messages until it exits.
  func run() async throws {
    for try await line in output.bytes.lines {
      if let message = try? JSONDecoder().decode(JSON.self, from: Data(line.utf8)) {
        receive(message)
      }
    }
    let failure = Failure(description: "agent exited")
    exited = failure
    for continuation in pending.values { continuation.resume(throwing: failure) }
    pending = [:]
    updatesContinuation.finish()
    throw failure
  }

  func request(_ method: String, _ params: JSON) async throws -> JSON {
    if let exited { throw exited }
    nextID += 1
    let id = nextID
    return try await withCheckedThrowingContinuation { continuation in
      pending[id] = continuation
      send([
        "jsonrpc": "2.0", "id": .number(Double(id)), "method": .string(method), "params": params,
      ])
    }
  }

  func notify(_ method: String, _ params: JSON) {
    send(["jsonrpc": "2.0", "method": .string(method), "params": params])
  }

  private func send(_ message: JSON) {
    guard var data = try? JSONEncoder().encode(message) else { return }
    data.append(0x0A)
    try? input.write(contentsOf: data)
  }

  private func receive(_ message: JSON) {
    if let method = message["method"]?.string {
      let params = message["params"] ?? .null
      if let id = message["id"] {
        respond(to: id, method: method, params: params)
      } else if method == "session/update", let update = params["update"] {
        updatesContinuation.yield(update)
      }
    } else if let id = message["id"]?.int, let continuation = pending.removeValue(forKey: id) {
      if let error = message["error"] {
        continuation.resume(
          throwing: Failure(description: error["message"]?.string ?? "agent error"))
      } else {
        continuation.resume(returning: message["result"] ?? .null)
      }
    }
  }

  /// Permissions are the agent's own policy, so a request that still reaches
  /// the voice layer is declined.
  private func respond(to id: JSON, method: String, params: JSON) {
    switch method {
    case "session/request_permission":
      let reject = params["options"]?.array?.first {
        $0["kind"]?.string?.hasPrefix("reject") == true
      }
      let outcome: JSON =
        if let optionId = reject?["optionId"] {
          ["outcome": "selected", "optionId": optionId]
        } else {
          ["outcome": "cancelled"]
        }
      send(["jsonrpc": "2.0", "id": id, "result": ["outcome": outcome]])
    default:
      send(["jsonrpc": "2.0", "id": id, "error": ["code": -32601, "message": "method not found"]])
    }
  }
}

extension Agent {
  /// Opens a session in `cwd` and returns its id. `instructions` are appended
  /// to the agent's system prompt, and thinking is off, since it delays the
  /// first spoken word. Both go through `_meta`, the Claude adapter's
  /// extension; other agents ignore it.
  func open(cwd: String, instructions: String, config: [(String, String)]) async throws -> String {
    _ = try await request(
      "initialize",
      [
        "protocolVersion": 1,
        "clientCapabilities": [
          "fs": ["readTextFile": false, "writeTextFile": false], "terminal": false,
        ],
        "clientInfo": ["name": "dotvoice", "version": "0.1.0"],
      ])
    let session = try await request(
      "session/new",
      [
        "cwd": .string(cwd),
        "mcpServers": [],
        "_meta": [
          "systemPrompt": ["append": .string(instructions)],
          "claudeCode": ["options": ["thinking": ["type": "disabled"]]],
        ],
      ])
    guard let id = session["sessionId"]?.string else {
      throw Failure(description: "session/new returned no session id")
    }
    let offered = Set(session["configOptions"]?.array?.compactMap { $0["id"]?.string } ?? [])
    for (key, value) in config {
      guard offered.contains(key) else {
        log("agent offers no option \(key), ignoring it")
        continue
      }
      _ = try await request(
        "session/set_config_option",
        ["sessionId": .string(id), "configId": .string(key), "value": .string(value)])
    }
    return id
  }

  /// Sends one user turn and returns, once the agent has finished it, why it stopped.
  func prompt(session: String, text: String) async throws -> String? {
    try await request(
      "session/prompt",
      ["sessionId": .string(session), "prompt": [["type": "text", "text": .string(text)]]]
    )["stopReason"]?.string
  }

  func cancel(session: String) {
    notify("session/cancel", ["sessionId": .string(session)])
  }
}

/// Status goes to stderr, so that stdout carries only the conversation.
func log(_ message: String) {
  FileHandle.standardError.write(Data("dotvoice: \(message)\n".utf8))
}
