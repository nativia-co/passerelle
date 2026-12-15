import XCTest
@testable import Passerelle

final class PresenterTests: XCTestCase {
    private let four = Checkout(amount: 15000, currency: "XAF", merchant: "Boutique Akwa", operators: [.mtnMomo, .orangeMoney, .wave, .mpesa])

    private func entry(_ s: PaymentSheetUiState) throws -> SheetEntryUiState {
        guard case let .entry(e) = s else { throw XCTSkip("not entry") }
        return e
    }

    private func waiting(_ s: PaymentSheetUiState) throws -> SheetWaitingUiState {
        guard case let .waiting(w) = s else { throw XCTSkip("not waiting") }
        return w
    }

    private func done(_ s: PaymentSheetUiState) throws -> SheetDoneUiState {
        guard case let .done(d) = s else { throw XCTSkip("not done") }
        return d
    }

    func testHeaderIsWordedForTheLocale() {
        let h = presentPaymentSheet(.entering(), checkout: akwa, strings: fr).header
        XCTAssertEqual(h.caption, "Paiement à")
        XCTAssertEqual(h.amountFigures, "15\u{202F}000")
        XCTAssertEqual(h.amountUnit, "FCFA")
        let k = presentPaymentSheet(.entering(), checkout: Checkout(amount: 150000, currency: "KES", merchant: "Duka", country: .kenya), strings: en).header
        XCTAssertEqual(k.amountFigures, "1,500.00")
        XCTAssertEqual(k.amountAccessibilityLabel, "1,500.00 KES")
    }

    func testEntryOffersOperatorsAndPayWaitsForAFullNumber() throws {
        let e = try entry(presentPaymentSheet(.entering(operator: .wave, digits: "67000"), checkout: four, strings: fr))
        XCTAssertNotNil(e.operatorsLabel)
        XCTAssertEqual(e.operators.map(\.brand), [.mtnMomo, .orangeMoney, .wave, .mpesa])
        XCTAssertEqual(e.selectedOperator, 2)
        XCTAssertFalse(e.canPay)
        XCTAssertEqual(e.phone.prefix, "+237")
        XCTAssertEqual(e.phone.groups, [1, 2, 2, 2, 2])
        let full = try entry(presentPaymentSheet(.entering(operator: .wave, digits: "670000000"), checkout: four, strings: fr))
        XCTAssertTrue(full.canPay)
        XCTAssertTrue(full.payLabel.contains("15\u{202F}000 FCFA"))
    }

    func testSingleOperatorNeedsNoChoice() throws {
        let one = Checkout(amount: 1, currency: "XAF", merchant: "M", operators: [.mtnMomo])
        XCTAssertNil(try entry(presentPaymentSheet(.entering(), checkout: one, strings: fr)).operatorsLabel)
    }

    func testGenericErrorAndBackendMessage() throws {
        let g = try entry(presentPaymentSheet(.entering(error: SheetState.genericError), checkout: akwa, strings: fr))
        XCTAssertEqual(g.phone.error, fr.errorGeneric)
        let m = try entry(presentPaymentSheet(.entering(error: "Numéro inconnu"), checkout: akwa, strings: fr))
        XCTAssertEqual(m.phone.error, "Numéro inconnu")
    }

    func testSendingIsBusy() throws {
        let s = try entry(presentPaymentSheet(.sending(operator: .mtnMomo, digits: "670000000"), checkout: akwa, strings: fr))
        XCTAssertTrue(s.busy)
        XCTAssertFalse(s.canPay)
        XCTAssertEqual(s.payLabel, fr.sending)
    }

    func testWaitingInstructionsCountdownOffline() throws {
        let w = try waiting(presentPaymentSheet(.waiting(payment(.pending), secondsLeft: 237, offline: true), checkout: akwa, strings: fr))
        XCTAssertTrue(w.instructions.contains("+237\u{00A0}6••"))
        XCTAssertEqual(w.expiry, fr.expiresIn("3:57"))
        XCTAssertEqual(w.offline, fr.offline)
        let wave = try waiting(presentPaymentSheet(.waiting(payment(.pending, op: .wave)), checkout: akwa, strings: fr))
        XCTAssertEqual(wave.instructions, fr.instructionsWave)
        XCTAssertNil(wave.expiry)
        XCTAssertNil(wave.offline)
    }

    func testOffersToOpenTheOperatorOnlyWhenPossible() throws {
        let p = payment(.pending, op: .wave, redirect: URL(string: "https://pay.wave.com/c/1"))
        XCTAssertEqual(try waiting(presentPaymentSheet(.waiting(p), checkout: akwa, strings: fr)).openOperatorLabel, fr.openOperator("Wave"))
        XCTAssertNil(try waiting(presentPaymentSheet(.waiting(p), checkout: akwa, strings: fr, canOpenOperator: false)).openOperatorLabel)
        XCTAssertNil(try waiting(presentPaymentSheet(.waiting(payment(.pending)), checkout: akwa, strings: fr)).openOperatorLabel)
    }

    func testDoneOutcomes() throws {
        let paid = try done(presentPaymentSheet(.done(payment(.succeeded)), checkout: akwa, strings: fr))
        XCTAssertEqual(paid.outcome, .paid)
        XCTAssertEqual(paid.primaryLabel, fr.close)
        XCTAssertNil(paid.closeLabel)
        XCTAssertEqual(paid.summary.map(\.isNumber), [true, false, true])
        let failed = try done(presentPaymentSheet(.done(payment(.failed, failureCode: "insufficient_funds")), checkout: akwa, strings: fr))
        XCTAssertEqual(failed.outcome, .failed)
        XCTAssertEqual(failed.detail, "\(fr.failureInsufficientFunds) \(fr.detailFailed)")
        XCTAssertEqual(failed.primaryLabel, fr.retry)
        XCTAssertEqual(failed.closeLabel, fr.close)
        let expired = try done(presentPaymentSheet(.done(payment(.expired)), checkout: akwa, strings: fr))
        XCTAssertEqual(expired.detail, fr.detailExpired)
    }

    func testStringsExistInBothLanguages() {
        XCTAssertNotEqual(fr.paying, "paying")
        XCTAssertNotEqual(en.paying, "paying")
        XCTAssertNotEqual(fr.paying, en.paying)
        XCTAssertTrue(en.pay("10 KES").contains("10 KES"))
    }
}

final class MapperTests: XCTestCase {
    func testEntryMapsToDesignSystemModels() throws {
        let four = Checkout(amount: 15000, currency: "XAF", merchant: "M", operators: [.mtnMomo, .wave])
        guard case let .entry(e) = presentPaymentSheet(.entering(operator: .wave, digits: "670000000"), checkout: four, strings: fr) else { return XCTFail() }
        XCTAssertEqual(e.toOperatorsLabel(), .field(fr.payWith))
        XCTAssertEqual(e.toOperatorChoice(.logos), .grid(options: [
            OperatorOptionUiModel(label: "MTN MoMo", mark: .logo(.mtnMomo)),
            OperatorOptionUiModel(label: "Wave", mark: .logo(.wave)),
        ], selectedIndex: 1, enabled: true))
        guard case let .grid(options, _, _) = e.toOperatorChoice(.neutral) else { return XCTFail() }
        XCTAssertEqual(options.map(\.mark), [.neutral(.mtnMomo, raised: true), .neutral(.wave, raised: false)])
        XCTAssertEqual(e.toPayButton(), .primary(e.payLabel, enabled: true))
        XCTAssertEqual(e.toCancelButton(), .secondary(fr.cancel, enabled: true))
    }

    func testBusyEntryDisablesEverything() throws {
        guard case let .entry(e) = presentPaymentSheet(.sending(operator: .mtnMomo, digits: "670000000"), checkout: akwa, strings: fr) else { return XCTFail() }
        guard case let .national(_, _, _, _, _, _, _, enabled) = e.toPhoneField() else { return XCTFail() }
        XCTAssertFalse(enabled)
        XCTAssertFalse(e.toPayButton().isEnabled)
        XCTAssertFalse(e.toCancelButton().isEnabled)
    }

    func testOutcomesMapToCrossingStates() throws {
        let cases: [(PaymentStatus, PasCrossingState)] = [(.succeeded, .joined), (.failed, .parted), (.expired, .faded)]
        for (status, crossing) in cases {
            guard case let .done(d) = presentPaymentSheet(.done(payment(status)), checkout: akwa, strings: fr) else { return XCTFail() }
            XCTAssertEqual(d.toCrossing(), .status(crossing, accessibilityLabel: d.title))
        }
    }

    func testWaitingMapsOptionalPartsOnlyWhenPresent() throws {
        guard case let .waiting(bare) = presentPaymentSheet(.waiting(payment(.pending)), checkout: akwa, strings: fr) else { return XCTFail() }
        XCTAssertNil(bare.toExpiry())
        XCTAssertNil(bare.toOffline())
        XCTAssertNil(bare.toOpenOperatorButton())
        XCTAssertEqual(bare.toCancelButton(), .quiet(fr.cancel))
        guard case let .waiting(full) = presentPaymentSheet(.waiting(payment(.pending), secondsLeft: 5, offline: true), checkout: akwa, strings: fr) else { return XCTFail() }
        XCTAssertEqual(full.toExpiry(), .text(fr.expiresIn("0:05")))
        XCTAssertNotNil(full.toOffline())
    }

    func testSummaryValuesReadAsNumbersOrWords() throws {
        guard case let .done(d) = presentPaymentSheet(.done(payment(.succeeded)), checkout: akwa, strings: fr) else { return XCTFail() }
        guard case let .receipt(rows) = d.toSummary() else { return XCTFail() }
        XCTAssertEqual(rows.map(\.style), [.number, .strong, .number])
        XCTAssertNil(d.toCloseButton())
    }
}
