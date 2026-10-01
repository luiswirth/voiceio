// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "dotvoice",
  platforms: [.macOS(.v15)],
  dependencies: [
    .package(url: "https://github.com/FluidInference/FluidAudio", from: "0.17.5"),
    .package(url: "https://github.com/apple/swift-argument-parser", from: "1.8.2"),
  ],
  targets: [
    .target(
      name: "Voice",
      dependencies: [.product(name: "FluidAudio", package: "FluidAudio")],
      resources: [.copy("voice-prompt.md")]
    ),
    .executableTarget(
      name: "dotvoice",
      dependencies: ["Voice", .product(name: "ArgumentParser", package: "swift-argument-parser")]
    ),
    .testTarget(name: "VoiceTests", dependencies: ["Voice"]),
  ]
)
