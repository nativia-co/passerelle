import XCTest
@testable import Passerelle

final class LogicTests: XCTestCase {
    func testFormatsAmountsTheWayCustomersReadThem() {
        XCTAssertEqual(Money.formatAmount(15000, currency: "XAF", french: true), "15\u{202F}000")
        XCTAssertEqual(Money.formatAmount(150000, currency: "KES", french: false), "1,500.00")
        XCTAssertEqual(Money.formatAmount(150005, currency: "KES", french: true), "1\u{202F}500,05")
        XCTAssertEqual(Money.currencyLabel("xof"), "FCFA")
    }

    func testKeepsNationalDigits() {
        XCTAssertEqual(Phone.digits("+237 6 70 00 00 00", country: .cameroon), "670000000")
        XCTAssertEqual(Phone.digits("0712345678", country: .kenya), "712345678")
        XCTAssertEqual(Phone.format("670000000", country: .cameroon), "6 70 00 00 00")
        XCTAssertEqual(Phone.detectOperator("690", country: .cameroon), .orangeMoney)
        XCTAssertEqual(Phone.detectOperator("0700", country: .ivoryCoast), .orangeMoney)
        XCTAssertNil(Phone.detectOperator("712", country: .kenya))
    }

    func testReadsTheJSONPasserelleReturns() throws {
        let json = """
        {"id":"pay_1","amount":15000,"currency":"XAF","operator":"wave","phone":"+221 7•• •• •• 00",
         "status":"pending","reference":"CMD-1","next_action":{"type":"redirect","url":"https://pay.wave.com/c/1"},
         "expires_at":"2026-12-15T09:03:57.000Z","unknown":1}
        """
        let p = try JSONDecoder().decode(Payment.self, from: Data(json.utf8))
        XCTAssertEqual(p.operator, .wave)
        XCTAssertEqual(p.status, .pending)
        XCTAssertEqual(p.redirectURL?.absoluteString, "https://pay.wave.com/c/1")
        XCTAssertEqual(p.expiresAt, nineAM.addingTimeInterval(237))
        let odd = try JSONDecoder().decode(Payment.self, from: Data(#"{"id":"p","amount":1,"currency":"XAF","status":"refunded","operator":"x"}"#.utf8))
        XCTAssertNil(odd.operator)
        XCTAssertEqual(odd.status, .pending)
    }

    @MainActor
    func testDetectsTheOperatorThenPaysAndFollowsToTheEnd() async {
        let backend = FakeBackend(reads: [.success(payment(.pending)), .success(payment(.succeeded))])
        let c = PaymentSheetController(checkout: akwa, backend: backend, firstPoll: 0.001, maxPoll: 0.002)
        XCTAssertFalse(c.canPay)
        c.typeNumber("6 70 00 00 00")
        XCTAssertEqual(c.state, .entering(operator: .mtnMomo, digits: "670000000"))
        XCTAssertTrue(c.canPay)
        await c.pay()
        XCTAssertEqual(c.state, .done(payment(.succeeded)))
        XCTAssertEqual(backend.requests.first?.phone, "+237670000000")
        XCTAssertEqual(backend.requests.first?.reference, "CMD-1042")
    }

    @MainActor
    func testAFailedCreationGoesBackToTheFormWithTheNumberKept() async {
        let backend = FakeBackend(created: .failure(PaymentError("HTTP 502")))
        let c = PaymentSheetController(checkout: akwa, backend: backend)
        c.typeNumber("690000000")
        await c.pay()
        XCTAssertEqual(c.state, .entering(operator: .orangeMoney, digits: "690000000", error: SheetState.genericError))
    }

    @MainActor
    func testAFailedStatusReadIsOfflineNeverAFailure() async {
        let backend = FakeBackend(reads: [.failure(PaymentError("offline")), .success(payment(.failed))])
        let c = PaymentSheetController(checkout: akwa, backend: backend, firstPoll: 0.001, maxPoll: 0.002)
        var seen: [SheetState] = []
        let sub = c.$state.sink { seen.append($0) }
        c.typeNumber("670000000")
        await c.pay()
        sub.cancel()
        XCTAssertTrue(seen.contains(.waiting(payment(.pending), offline: true)))
        XCTAssertEqual(c.state, .done(payment(.failed)))
        c.retry()
        XCTAssertEqual(c.state, .entering(operator: .mtnMomo, digits: "670000000"))
    }

    @MainActor
    func testCountsDownToTheExpiry() async {
        let p = payment(.expired, expiresAt: nineAM.addingTimeInterval(237))
        let pending = payment(.pending, expiresAt: nineAM.addingTimeInterval(237))
        let backend = FakeBackend(created: .success(pending), reads: [.success(p)])
        let c = PaymentSheetController(checkout: akwa, backend: backend, now: { nineAM }, firstPoll: 0.001)
        var seen: [SheetState] = []
        let sub = c.$state.sink { seen.append($0) }
        c.typeNumber("670000000")
        await c.pay()
        sub.cancel()
        XCTAssertTrue(seen.contains(.waiting(pending, secondsLeft: 237)))
        XCTAssertEqual(c.state, .done(p))
    }

    @MainActor
    func testStopEndsFollowing() async {
        let c = PaymentSheetController(checkout: akwa, backend: FakeBackend(), firstPoll: 0.05)
        c.typeNumber("670000000")
        let task = Task { await c.pay() }
        try? await Task.sleep(nanoseconds: 10_000_000)
        c.stop()
        await task.value
        XCTAssertEqual(c.state, .waiting(payment(.pending)))
        XCTAssertEqual(PaymentSheet.result(of: c.payment), .cancelled(payment(.pending)))
    }
}
