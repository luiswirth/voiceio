import Foundation
import Testing

@testable import Voice

@Test func sentencesSplitAtTerminatorsAndLineBreaks() {
  var sentences = Sentences()
  #expect(sentences.add("So, two th") == [])
  #expect(sentences.add("ings. First") == ["So, two things."])
  #expect(sentences.add(" one\nSecond, version 2.5 is out") == ["First one"])
  #expect(sentences.flush() == ["Second, version 2.5 is out"])
}

@Test func sentencesDropMarkup() {
  var sentences = Sentences()
  #expect(sentences.add("**Bold** and `code`. ") == ["Bold and code."])
  #expect(sentences.flush() == [])
}

@Test func jsonRoundTripsMessages() throws {
  let message: JSON = [
    "jsonrpc": "2.0", "id": 1, "result": ["ok": true, "items": [nil, 2.5, "x"]],
  ]
  let decoded = try JSONDecoder().decode(JSON.self, from: JSONEncoder().encode(message))
  #expect(decoded == message)
  #expect(decoded["id"]?.int == 1)
  #expect(decoded["result"]?["ok"] == true)
}

@Test func sentencesStartAtALongEnoughClause() {
  var sentences = Sentences(clause: 4)
  #expect(sentences.add("Yes, so the deploy failed, ") == ["Yes, so the deploy failed,"])
  #expect(
    sentences.add("because the migration, which ran, timed out. ") == [
      "because the migration, which ran, timed out."
    ])
}
