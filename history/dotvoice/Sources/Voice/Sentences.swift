import Foundation

/// Cuts streamed text into sentences, the unit that speech is synthesized in,
/// so that speaking starts before the reply is complete. The first piece may
/// end at a clause of `clause` words or more, so that speaking starts before
/// the first sentence is complete too.
struct Sentences {
  private var buffer = ""
  private var first = true
  private let clause: Int

  init(clause: Int = 4) {
    self.clause = clause
  }

  /// Appends a chunk and returns the sentences it completes.
  mutating func add(_ chunk: String) -> [String] {
    buffer += chunk
    var sentences: [String] = []
    while let end = boundary() {
      sentences.append(contentsOf: Self.clean(String(buffer[..<end])))
      buffer = String(buffer[end...])
      first = false
    }
    return sentences
  }

  /// Returns what is left once the stream has ended.
  mutating func flush() -> [String] {
    defer { buffer = "" }
    return Self.clean(buffer)
  }

  /// The end of the first sentence: after a terminator followed by
  /// whitespace, or at a line break; for the first piece, also after a
  /// comma or a dash that ends a clause long enough.
  private func boundary() -> String.Index? {
    var previous: Character?
    var words = 0
    for index in buffer.indices {
      let character = buffer[index]
      if character.isNewline { return buffer.index(after: index) }
      if character.isWhitespace, let previous {
        if ".!?;:".contains(previous) { return index }
        if first, words + 1 >= clause, ",–—".contains(previous) { return index }
        if !previous.isWhitespace { words += 1 }
      }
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
