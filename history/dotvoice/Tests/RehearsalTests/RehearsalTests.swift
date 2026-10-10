import Testing

@testable import Rehearsal

@Test func wordsIgnoreCaseAndPunctuation() {
  #expect(Analysis.words("So, it's two… Things!") == ["so", "it's", "two", "things"])
}
