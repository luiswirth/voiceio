import CoreML
import Foundation

/// Judges from the audio alone whether the user has finished their turn
/// (Smart Turn v3.2, in a Core ML build that computes its own spectrogram).
public final class TurnDetector: @unchecked Sendable {
  private static let repo = "aufklarer/Smart-Turn-v3.2-CoreML"
  private static let revision = "75f069717f500947195fa1945c46ddb472559cff"
  private static let files = [
    "coremldata.bin", "model.mil", "weights/weight.bin", "analytics/coremldata.bin",
  ]
  private static let sampleRate = 16_000
  /// The model sees the last 8 s at 16 kHz.
  private static let window = 128_000

  private let model: MLModel
  private let input: MLMultiArray

  public init() async throws {
    model = try MLModel(contentsOf: try await Self.download())
    input = try MLMultiArray(shape: [1, NSNumber(value: Self.window)], dataType: .float32)
  }

  /// How likely `turn`, the user's audio since the turn started, sounds finished.
  public func probability(_ turn: [Float]) throws -> Float {
    let samples = turn.suffix(Self.window)
    let pointer = input.dataPointer.assumingMemoryBound(to: Float.self)
    let padding = Self.window - samples.count
    pointer.update(repeating: 0, count: padding)
    samples.withUnsafeBufferPointer {
      (pointer + padding).update(from: $0.baseAddress!, count: samples.count)
    }
    let output = try model.prediction(
      from: MLDictionaryFeatureProvider(dictionary: ["audio": input]))
    return output.featureValue(for: "probability")!.multiArrayValue![0].floatValue
  }

  /// `samples` with each silence inside cut to `gap` samples around its
  /// middle; a silence at the end stays whole. Silence is a 10 ms frame far
  /// quieter than the loudest one.
  public static func closingSilences(in samples: [Float], to gap: Int) -> [Float] {
    let frame = sampleRate / 100
    let levels = stride(from: 0, to: samples.count, by: frame).map { from in
      let slice = samples[from..<min(samples.count, from + frame)]
      return (slice.reduce(0) { $0 + $1 * $1 } / Float(slice.count)).squareRoot()
    }
    let floor = max(0.002, (levels.max() ?? 0) * 0.02)
    let kept = gap / frame
    var closed: [Float] = []
    var index = 0
    while index < levels.count {
      var end = index
      while end < levels.count, levels[end] < floor { end += 1 }
      if end - index > kept, end < levels.count {
        closed += samples[(index * frame)..<((index + kept / 2) * frame)]
        closed += samples[((end - (kept - kept / 2)) * frame)..<(end * frame)]
        index = end
      } else {
        let next = max(end, index + 1)
        closed += samples[(index * frame)..<min(samples.count, next * frame)]
        index = next
      }
    }
    return closed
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
