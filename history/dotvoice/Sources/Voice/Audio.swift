@preconcurrency import AVFoundation

/// Microphone and speaker on one engine, so that voice processing can cancel
/// the speaker's echo out of the microphone.
final class Audio: @unchecked Sendable {
  /// What the speech synthesizer produces.
  static let speechFormat = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!
  /// What voice activity detection and speech recognition consume.
  static let listenFormat = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!

  private let engine = AVAudioEngine()
  private let player = AVAudioPlayerNode()

  /// Starts the speaker and, if `listening`, the microphone, which it
  /// returns as 16 kHz mono samples.
  func start(listening: Bool) throws -> AsyncStream<[Float]> {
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

  /// Queues speech behind what is already queued. `played` runs once it has
  /// been heard, or once `stop` discards it.
  func play(_ samples: [Float], played: @escaping @Sendable () -> Void) {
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

  /// The speaker's position in speech samples. It stands still while paused.
  var playhead: Int {
    guard let now = player.lastRenderTime, let time = player.playerTime(forNodeTime: now) else {
      return 0
    }
    return Int(time.sampleTime)
  }

  func pause() { player.pause() }

  func resume() { player.play() }

  /// Discards everything queued and resets the playhead.
  func stop() {
    player.stop()
    player.play()
  }
}
