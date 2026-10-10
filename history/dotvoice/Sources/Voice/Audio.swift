@preconcurrency import AVFoundation

/// The ends of a conversation: a microphone and a speaker.
public protocol Audio: AnyObject, Sendable {
  /// Starts the speaker and, if `listening`, the microphone, which it
  /// returns as mono samples at `listenRate`.
  func start(listening: Bool) throws -> AsyncStream<[Float]>
  /// Queues mono samples at `speechRate` behind what is already queued.
  /// `played` runs once they have been heard, or once `stop` discards them.
  func play(_ samples: [Float], played: @escaping @Sendable () -> Void)
  /// The speaker's position in speech samples. It advances while the speaker
  /// runs, also with nothing queued, and stands still while it is paused.
  var playhead: Int { get }
  func pause()
  func resume()
  /// Discards everything queued and resets the playhead.
  func stop()
}

/// What the speech synthesizer produces.
public let speechRate = 24_000
/// What voice activity detection and speech recognition consume.
public let listenRate = 16_000

/// Microphone and speaker on one engine, so that voice processing can cancel
/// the speaker's echo out of the microphone.
public final class EngineAudio: Audio, @unchecked Sendable {
  static let speechFormat = AVAudioFormat(
    standardFormatWithSampleRate: Double(speechRate), channels: 1)!
  static let listenFormat = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: Double(listenRate), channels: 1,
    interleaved: false)!

  private let engine = AVAudioEngine()
  private let player = AVAudioPlayerNode()

  public init() {}

  public func start(listening: Bool) throws -> AsyncStream<[Float]> {
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: Self.speechFormat)
    // Voice processing comes after the output graph exists: enabled on an
    // engine without one, the output unit fails to initialize (-10875).
    if listening {
      try engine.inputNode.setVoiceProcessingEnabled(true)
      engine.inputNode.voiceProcessingOtherAudioDuckingConfiguration = .init(
        enableAdvancedDucking: false, duckingLevel: .min)
    }
    guard listening else {
      try engine.start()
      player.play()
      return AsyncStream { $0.finish() }
    }
    let input = engine.inputNode

    let format = input.outputFormat(forBus: 0)
    guard let converter = AVAudioConverter(from: format, to: Self.listenFormat) else {
      throw Agent.Failure(description: "cannot convert microphone format \(format)")
    }
    // Voice processing delivers its one processed signal on every channel,
    // without a channel layout, from which a downmix makes silence.
    converter.channelMap = [0]
    let (stream, continuation) = AsyncStream.makeStream(of: [Float].self)
    input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in
      continuation.yield(Self.convert(buffer, with: converter))
    }
    try engine.start()
    player.play()
    return stream
  }

  private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter)
    -> [Float]
  {
    let ratio = listenFormat.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 16
    guard let converted = AVAudioPCMBuffer(pcmFormat: listenFormat, frameCapacity: capacity) else {
      return []
    }
    nonisolated(unsafe) var supplied = false
    converter.convert(to: converted, error: nil) { _, status in
      if supplied {
        status.pointee = .noDataNow
        return nil
      }
      supplied = true
      status.pointee = .haveData
      return buffer
    }
    guard let channel = converted.floatChannelData?[0] else { return [] }
    return Array(UnsafeBufferPointer(start: channel, count: Int(converted.frameLength)))
  }

  public func play(_ samples: [Float], played: @escaping @Sendable () -> Void) {
    guard
      let buffer = AVAudioPCMBuffer(
        pcmFormat: Self.speechFormat, frameCapacity: AVAudioFrameCount(samples.count))
    else { return }
    buffer.frameLength = AVAudioFrameCount(samples.count)
    samples.withUnsafeBufferPointer {
      buffer.floatChannelData![0].update(from: $0.baseAddress!, count: samples.count)
    }
    player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { _ in played() }
  }

  public var playhead: Int {
    guard let now = player.lastRenderTime, let time = player.playerTime(forNodeTime: now) else {
      return 0
    }
    return Int(time.sampleTime)
  }

  public func pause() { player.pause() }

  public func resume() { player.play() }

  public func stop() {
    player.stop()
    player.play()
  }
}
