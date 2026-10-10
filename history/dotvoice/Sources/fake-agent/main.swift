// An ACP agent that replies from a script, for rehearsals: the `agent` object
// of a scenario file, given as the first argument.
//
//   "agent": {"delay": 0.8, "rate": 30, "replies": ["…", "…"]}
//
// `delay` is the seconds before the first chunk, `rate` the words per second
// it streams at, and `replies` answer the prompts in order, the last one
// repeating. With `--log <file>`, every prompt and cancel it receives is
// logged there as JSON lines, with the seconds since it started.

import Foundation

struct Script {
  var delay = 0.8
  var rate = 30.0
  var replies = ["Okay."]
}

/// A JSON-RPC id, echoed back as it came.
struct ID: @unchecked Sendable {
  let value: Any
}

let arguments = CommandLine.arguments
let script: Script = {
  var script = Script()
  if arguments.count > 1,
    let data = FileManager.default.contents(atPath: arguments[1]),
    let scenario = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let agent = scenario["agent"] as? [String: Any]
  {
    script.delay = agent["delay"] as? Double ?? script.delay
    script.rate = agent["rate"] as? Double ?? script.rate
    script.replies = agent["replies"] as? [String] ?? script.replies
  }
  return script
}()
let logPath = arguments.firstIndex(of: "--log").flatMap {
  $0 + 1 < arguments.count ? arguments[$0 + 1] : nil
}
let started = Date()
let lock = NSLock()
nonisolated(unsafe) var cancelled = false
nonisolated(unsafe) var prompts = 0

func send(_ message: [String: Any]) {
  lock.lock()
  defer { lock.unlock() }
  var data = try! JSONSerialization.data(withJSONObject: message)
  data.append(0x0A)
  FileHandle.standardOutput.write(data)
}

func record(_ event: String, _ fields: [String: Any] = [:]) {
  guard let logPath else { return }
  var entry = fields
  entry["t"] = Date().timeIntervalSince(started)
  entry["event"] = event
  var data = try! JSONSerialization.data(withJSONObject: entry, options: [.sortedKeys])
  data.append(0x0A)
  lock.lock()
  defer { lock.unlock() }
  if let handle = FileHandle(forWritingAtPath: logPath) {
    handle.seekToEndOfFile()
    handle.write(data)
    try? handle.close()
  } else {
    FileManager.default.createFile(atPath: logPath, contents: data)
  }
}

func reply(to id: ID, session: String, text: String) {
  lock.lock()
  cancelled = false
  let reply = script.replies[min(prompts, script.replies.count - 1)]
  prompts += 1
  lock.unlock()
  record("prompt", ["text": text])
  DispatchQueue.global().async {
    Thread.sleep(forTimeInterval: script.delay)
    var reason = "end_turn"
    let words = reply.split(separator: " ", omittingEmptySubsequences: false)
    for (index, word) in words.enumerated() {
      lock.lock()
      let stop = cancelled
      lock.unlock()
      if stop {
        reason = "cancelled"
        break
      }
      let chunk = index == 0 ? String(word) : " " + word
      send([
        "jsonrpc": "2.0", "method": "session/update",
        "params": [
          "sessionId": session,
          "update": [
            "sessionUpdate": "agent_message_chunk", "content": ["type": "text", "text": chunk],
          ],
        ],
      ])
      Thread.sleep(forTimeInterval: 1 / script.rate)
    }
    record("done", ["stopReason": reason])
    send(["jsonrpc": "2.0", "id": id.value, "result": ["stopReason": reason]])
  }
}

while let line = readLine() {
  guard let data = line.data(using: .utf8),
    let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let method = message["method"] as? String
  else { continue }
  let params = message["params"] as? [String: Any] ?? [:]
  let id = message["id"]
  switch method {
  case "initialize":
    send(["jsonrpc": "2.0", "id": id!, "result": ["protocolVersion": 1, "agentCapabilities": [:]]])
  case "session/new":
    send(["jsonrpc": "2.0", "id": id!, "result": ["sessionId": "rehearsal"]])
  case "session/prompt":
    let text =
      (params["prompt"] as? [[String: Any]])?.compactMap { $0["text"] as? String }
      .joined() ?? ""
    reply(to: ID(value: id!), session: params["sessionId"] as? String ?? "", text: text)
  case "session/cancel":
    record("cancel")
    lock.lock()
    cancelled = true
    lock.unlock()
  default:
    if let id {
      send(["jsonrpc": "2.0", "id": id, "error": ["code": -32601, "message": "method not found"]])
    }
  }
}
