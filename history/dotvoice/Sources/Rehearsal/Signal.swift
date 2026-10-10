@preconcurrency import AVFoundation
import Foundation

/// Sample-level helpers for staging audio.
enum Signal {
  /// Resamples mono audio from one rate to another.
  static func resample(_ samples: [Float], from source: Int, to target: Int) -> [Float] {
    guard source != target, !samples.isEmpty else { return samples }
    let input = AVAudioFormat(
      commonFormat: .pcmFormatFloat32, sampleRate: Double(source), channels: 1, interleaved: false)!
    let output = AVAudioFormat(
      commonFormat: .pcmFormatFloat32, sampleRate: Double(target), channels: 1, interleaved: false)!
    let converter = AVAudioConverter(from: input, to: output)!
    let buffer = AVAudioPCMBuffer(
      pcmFormat: input, frameCapacity: AVAudioFrameCount(samples.count))!
    buffer.frameLength = AVAudioFrameCount(samples.count)
    samples.withUnsafeBufferPointer {
      buffer.floatChannelData![0].update(from: $0.baseAddress!, count: samples.count)
    }
    let capacity = AVAudioFrameCount(samples.count * target / source + 1024)
    let converted = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: capacity)!
    nonisolated(unsafe) var supplied = false
    converter.convert(to: converted, error: nil) { _, status in
      if supplied {
        status.pointee = .endOfStream
        return nil
      }
      supplied = true
      status.pointee = .haveData
      return buffer
    }
    return Array(
      UnsafeBufferPointer(start: converted.floatChannelData![0], count: Int(converted.frameLength)))
  }

  /// Reads an audio file as mono samples at `rate`, from its first channel.
  static func read(_ url: URL, rate: Int) throws -> [Float] {
    let file = try AVAudioFile(forReading: url)
    let format = file.processingFormat
    let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(file.length))!
    try file.read(into: buffer)
    let samples = Array(
      UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength)))
    return resample(samples, from: Int(format.sampleRate), to: rate)
  }

  /// `samples` with `seconds` of silence put in at the quietest 10 ms in
  /// the middle third, as a pause between words.
  static func pausing(_ samples: [Float], for seconds: Double, rate: Int) -> [Float] {
    let frame = rate / 100
    let frames = (samples.count / 3 / frame)..<(2 * samples.count / 3 / frame)
    guard
      let quietest = frames.min(by: {
        level(samples, $0 * frame, frame) < level(samples, $1 * frame, frame)
      })
    else { return samples }
    let at = quietest * frame + frame / 2
    return Array(samples[..<at]) + [Float](repeating: 0, count: Int(seconds * Double(rate)))
      + samples[at...]
  }

  private static func level(_ samples: [Float], _ from: Int, _ count: Int) -> Float {
    samples[from..<min(samples.count, from + count)].reduce(0) { $0 + $1 * $1 }
  }

  /// Cuts the silence off both ends, keeping a short margin. Silence is a
  /// 10 ms frame far quieter than the loudest one, so that a recording's
  /// noise floor counts as silence too.
  static func trim(_ samples: [Float], rate: Int) -> [Float] {
    let frame = rate / 100
    let levels = stride(from: 0, to: samples.count, by: frame).map {
      (level(samples, $0, frame) / Float(frame)).squareRoot()
    }
    let floor = max(0.003, (levels.max() ?? 0) * 0.05)
    guard let first = levels.firstIndex(where: { $0 > floor }),
      let last = levels.lastIndex(where: { $0 > floor })
    else { return [] }
    let margin = rate / 50
    return Array(
      samples[max(0, first * frame - margin)..<min(samples.count, (last + 1) * frame + margin)])
  }

  /// A cough: a burst of filtered noise with a sharp onset and a decay.
  static func cough(seconds: Double, rate: Int, random: inout Random) -> [Float] {
    let count = Int(seconds * Double(rate))
    var low: Float = 0
    var samples = [Float](repeating: 0, count: count)
    for index in 0..<count {
      let time = Float(index) / Float(rate)
      let envelope = min(1, time / 0.015) * exp(-time / Float(seconds / 3))
      low += 0.35 * (random.gaussian() - low)
      samples[index] = 0.5 * envelope * low
    }
    return samples
  }

  /// Writes 16-bit PCM, one array per channel, all of the same rate.
  static func writeWAV(_ channels: [[Float]], rate: Int, to url: URL) throws {
    let frames = channels.map(\.count).max() ?? 0
    var data = Data()
    func append<T: FixedWidthInteger>(_ value: T) {
      withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
    }
    let bytes = frames * channels.count * 2
    data.append(contentsOf: Array("RIFF".utf8))
    append(UInt32(36 + bytes))
    data.append(contentsOf: Array("WAVEfmt ".utf8))
    append(UInt32(16))
    append(UInt16(1))
    append(UInt16(channels.count))
    append(UInt32(rate))
    append(UInt32(rate * channels.count * 2))
    append(UInt16(channels.count * 2))
    append(UInt16(16))
    data.append(contentsOf: Array("data".utf8))
    append(UInt32(bytes))
    data.reserveCapacity(data.count + bytes)
    for frame in 0..<frames {
      for channel in channels {
        let sample = frame < channel.count ? channel[frame] : 0
        append(Int16(max(-1, min(1, sample)) * Float(Int16.max)))
      }
    }
    try data.write(to: url)
  }
}

/// A seeded generator, so that a scenario stages the same audio every run.
struct Random {
  private var state: UInt64

  init(seed: UInt64) { state = seed }

  /// SplitMix64.
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return z ^ (z >> 31)
  }

  mutating func uniform() -> Float { Float(next() >> 40) / Float(1 << 24) }

  /// A standard normal sample, by Box–Muller.
  mutating func gaussian() -> Float {
    let u = max(uniform(), 1e-7)
    return (-2 * log(u)).squareRoot() * cos(2 * .pi * uniform())
  }
}
