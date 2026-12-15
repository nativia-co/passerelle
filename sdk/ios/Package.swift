// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "Passerelle",
    defaultLocalization: "fr",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [
        .library(name: "Passerelle", targets: ["Passerelle"]),
    ],
    targets: [
        .target(name: "Passerelle", resources: [.process("Resources")]),
        .testTarget(name: "PasserelleTests", dependencies: ["Passerelle"]),
    ]
)
