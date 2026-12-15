#if os(iOS)
import SwiftUI
import UIKit
import XCTest
@testable import Passerelle

/// Draws every step of the sheet on an iPhone-sized screen and writes PNGs to sdk/ios/screenshots/.
/// The same scenarios as the Flutter goldens, so both SDKs can be compared side by side.
@MainActor
final class ScreenshotTests: XCTestCase {
    private let four = Checkout(
        amount: 15000, currency: "XAF", merchant: "Boutique Akwa", reference: "CMD-1042",
        operators: [.mtnMomo, .orangeMoney, .wave, .mpesa]
    )

    private func shoot(
        _ name: String, _ state: SheetState, checkout: Checkout = akwa, dark: Bool = false,
        strings: PasserelleStrings = fr, textSize: DynamicTypeSize = .large
    ) throws {
        let colors: PasserelleColors = dark ? .dark : .light
        let ui = presentPaymentSheet(state, checkout: checkout, strings: strings)
        let root = ZStack(alignment: .bottom) {
            colors.bg
            colors.scrim
            PaymentSheetScreen(ui) { _ in }
                .frame(maxWidth: PasSize.sheetMaxWidth)
                .padding(.top, 34)
        }
        .ignoresSafeArea()
        .passerelleColors(colors)
        .environment(\.colorScheme, dark ? .dark : .light)
        .environment(\.dynamicTypeSize, textSize)
        .transaction { $0.disablesAnimations = true }

        let size = CGSize(width: 390, height: 844)
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        let host = UIHostingController(rootView: root)
        host.view.frame = window.bounds
        window.rootViewController = host
        window.makeKeyAndVisible()
        RunLoop.main.run(until: Date().addingTimeInterval(0.6))

        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        // Unit tests run without a host app, where drawHierarchy draws black: render the layers.
        let image = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            host.view.layer.render(in: ctx.cgContext)
        }
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../screenshots").standardized
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try XCTUnwrap(image.pngData())
        try data.write(to: dir.appendingPathComponent("\(name).png"))
        add(XCTAttachment(image: image))
        window.isHidden = true
    }

    private let waiting = payment(.pending, expiresAt: nineAM.addingTimeInterval(237))

    func testChoose() throws { try shoot("choose", .entering(), checkout: four) }
    func testFilled() throws { try shoot("filled", .entering(operator: .mtnMomo, digits: "670000000")) }
    func testWaiting() throws { try shoot("waiting", .waiting(waiting, secondsLeft: 237)) }
    func testPaid() throws { try shoot("paid", .done(payment(.succeeded))) }
    func testFailed() throws { try shoot("failed", .done(payment(.failed, failureCode: "insufficient_funds"))) }
    func testError() throws {
        try shoot("error", .entering(operator: .orangeMoney, digits: "690000000", error: SheetState.genericError))
    }
    func testDark() throws {
        let noRef = Checkout(amount: 15000, currency: "XAF", merchant: "Boutique Akwa", operators: [.mtnMomo, .orangeMoney, .wave, .mpesa])
        try shoot("dark", .entering(operator: .mpesa), checkout: noRef, dark: true)
    }
    func testEnglishKenya() throws {
        let duka = Checkout(amount: 150000, currency: "KES", merchant: "Duka la Mama", country: .kenya)
        try shoot("english-kenya", .entering(operator: .mpesa, digits: "712345678"), checkout: duka, strings: en)
    }
    func testLargeText() throws {
        try shoot("large-text", .entering(operator: .mtnMomo, digits: "670000000"), textSize: .accessibility1)
    }
}
#endif
