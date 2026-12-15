// swift-tools-version: 5.9
// Swift Package Manager reads packages at the root of a repository: this manifest exposes the
// iOS SDK in sdk/ios. Develop and test from sdk/ios/Package.swift.
import PackageDescription

let package = Package(
    name: "Passerelle",
    defaultLocalization: "fr",
    platforms: [.iOS(.v16), .macOS(.v14)],
    products: [
        .library(name: "Passerelle", targets: ["Passerelle"]),
    ],
    targets: [
        .target(name: "Passerelle", path: "sdk/ios/Sources/Passerelle", resources: [.process("Resources")]),
    ]
)
