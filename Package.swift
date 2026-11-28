// swift-tools-version: 5.9
//
// The iOS/macOS SDK. Its code is in packages/idenplane-ios; this manifest is
// at the root because Swift Package Manager only reads the root of a
// repository, so that
//
//     .package(url: "https://github.com/idenplane/idenplane", from: "0.15.0")
//
// resolves. Versions are the repository's release tags (v0.15.0 and later).
// Keep it in step with packages/idenplane-ios/Package.swift.

import PackageDescription

let package = Package(
    name: "Idenplane",
    platforms: [
        .iOS(.v15),
        .macOS(.v12),
    ],
    products: [
        .library(
            name: "Idenplane",
            targets: ["Idenplane"]
        ),
    ],
    dependencies: [],
    targets: [
        .target(
            name: "Idenplane",
            dependencies: [],
            path: "packages/idenplane-ios/Sources/Idenplane",
            swiftSettings: [
                .enableExperimentalFeature("StrictConcurrency"),
            ]
        ),
        .testTarget(
            name: "IdenplaneTests",
            dependencies: ["Idenplane"],
            path: "packages/idenplane-ios/Tests/IdenplaneTests"
        ),
    ]
)
