import Foundation

/// Cuts streamed text into sentences, the unit that speech is synthesized in,
/// so that speaking starts before the reply is complete.
struct Sentences {
  private var buffer = ""

  /// Appends a chunk and returns the sentences it completes.
  mutating func add(_ chunk: String) -> [String] {
    buffer += chunk
    var sentences: [String] = []
    while let end = boundary() {
      sentences.append(contentsOf: Self.clean(String(buffer[..<end])))
      buffer = String(buffer[end...])
    }
    return sentences
  }

  /// Returns what is left once the stream has ended.
  mutating func flush() -> [String] {
    defer { buffer = "" }
    return Self.clean(buffer)
  }

  /// The end of the first sentence: after a terminator followed by
  /// whitespace, or at a line break.
  private func boundary() -> String.Index? {
    var previous: Character?
    for index in buffer.indices {
      let character = buffer[index]
      if character.isNewline { return buffer.index(after: index) }
      if character.isWhitespace, let previous, ".!?;:".contains(previous) { return index }
      previous = character
    }
    return nil
  }

  /// Drops markup that would be read aloud literally.
  private static func clean(_ text: String) -> [String] {
    let spoken = text.filter { !"*#`".contains($0) }.trimmingCharacters(in: .whitespacesAndNewlines)
    return spoken.isEmpty ? [] : [spoken]
  }
}
