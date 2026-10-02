import CoreML
import Foundation

/// Judges from the audio alone whether the user has finished their turn
/// (Smart Turn v3.2, in a Core ML build that computes its own spectrogram).
final class TurnDetector: @unchecked Sendable {
  private static let repo = "aufklarer/Smart-Turn-v3.2-CoreML"
  private static let revision = "75f069717f500947195fa1945c46ddb472559cff"
  private static let files = [
    "coremldata.bin", "model.mil", "weights/weight.bin", "analytics/coremldata.bin",
  ]
  /// The model sees the last 8 s at 16 kHz.
  private static let window = 128_000

  private let model: MLModel
  private let input: MLMultiArray

  init() async throws {
    model = try MLModel(contentsOf: try await Self.download())
    input = try MLMultiArray(shape: [1, NSNumber(value: Self.window)], dataType: .float32)
  }

  /// Whether `turn`, the user's audio since the turn started, sounds finished.
  func isComplete(_ turn: [Float]) throws -> Bool {
    let samples = turn.suffix(Self.window)
    let pointer = input.dataPointer.assumingMemoryBound(to: Float.self)
    let padding = Self.window - samples.count
    pointer.update(repeating: 0, count: padding)
    samples.withUnsafeBufferPointer {
      (pointer + padding).update(from: $0.baseAddress!, count: samples.count)
    }
    let output = try model.prediction(
      from: MLDictionaryFeatureProvider(dictionary: ["audio": input]))
    return output.featureValue(for: "probability")!.multiArrayValue![0].floatValue > 0.5
  }

  /// The compiled model, fetched once into the cache at the pinned revision.
  private static func download() async throws -> URL {
    let model = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appending(path: "dotvoice/smart-turn/\(revision)/smart_turn.mlmodelc")
    for file in files {
      let destination = model.appending(path: file)
      if FileManager.default.fileExists(atPath: destination.path) { continue }
      let source = URL(
        string:
          "https://huggingface.co/\(repo)/resolve/\(revision)/smart_turn.mlmodelc/\(file)")!
      let (download, response) = try await URLSession.shared.download(from: source)
      guard (response as? HTTPURLResponse)?.statusCode == 200 else {
        throw Agent.Failure(description: "cannot download \(source)")
      }
      try FileManager.default.createDirectory(
        at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
      try FileManager.default.moveItem(at: download, to: destination)
    }
    return model
  }
}
