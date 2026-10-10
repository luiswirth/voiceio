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
    .target(
      name: "Rehearsal",
      dependencies: ["Voice", .product(name: "FluidAudio", package: "FluidAudio")]
    ),
    .executableTarget(
      name: "dotvoice",
      dependencies: [
        "Voice", "Rehearsal", .product(name: "ArgumentParser", package: "swift-argument-parser"),
      ]
    ),
    .executableTarget(name: "fake-agent"),
    .testTarget(name: "VoiceTests", dependencies: ["Voice"]),
    .testTarget(name: "RehearsalTests", dependencies: ["Rehearsal", "Voice"]),
  ]
)
