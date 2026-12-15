import Foundation

/// Words and formats the sheet's state for the screen. Pure: the same input gives the same output.
///
/// `canOpenOperator` is false when the app cannot open the operator's page or app: the sheet
/// then does not offer to.
public func presentPaymentSheet(
    _ state: SheetState,
    checkout: Checkout,
    strings l: PasserelleStrings,
    canOpenOperator: Bool = true
) -> PaymentSheetUiState {
    let french = l.language.hasPrefix("fr")
    let figures = Money.formatAmount(checkout.amount, currency: checkout.currency, french: french)
    let unit = Money.currencyLabel(checkout.currency)
    let header = SheetHeaderUiModel(
        caption: l.paying,
        merchant: checkout.merchant,
        amountFigures: figures,
        amountUnit: unit,
        amountAccessibilityLabel: "\(figures) \(unit)"
    )
    let total = "\(figures) \(unit)"
    switch state {
    case let .entering(op, digits, error):
        return .entry(entry(header, checkout, l, op, digits, error, busy: false, total: total))
    case let .sending(op, digits):
        return .entry(entry(header, checkout, l, op, digits, nil, busy: true, total: total))
    case let .waiting(p, left, offline):
        return .waiting(waiting(header, p, left, offline, l, canOpenOperator))
    case let .done(p):
        return .done(done(header, p, l))
    }
}

private func entry(
    _ header: SheetHeaderUiModel, _ checkout: Checkout, _ l: PasserelleStrings,
    _ op: Operator?, _ digits: String, _ error: String?, busy: Bool, total: String
) -> SheetEntryUiState {
    let country = checkout.country
    return SheetEntryUiState(
        header: header,
        operatorsLabel: checkout.operators.count > 1 ? l.payWith : nil,
        operators: checkout.operators.map { SheetOperatorUiModel(name: $0.displayName, brand: brandOf($0)) },
        selectedOperator: op.flatMap { checkout.operators.firstIndex(of: $0) },
        phone: SheetPhoneUiModel(
            label: l.phoneLabel,
            prefix: "+\(country.callingCode)",
            digits: digits,
            groups: country.groups,
            hint: l.phoneHint,
            accessibilityLabel: l.phoneAccessibility(country.callingCode),
            error: error.map { $0 == SheetState.genericError ? l.errorGeneric : $0 }
        ),
        payLabel: busy ? l.sending : l.pay(total),
        canPay: !busy && op != nil && Phone.isComplete(digits, country: country),
        cancelLabel: l.cancel,
        busy: busy,
        pinNotice: l.neverPin
    )
}

private func waiting(
    _ header: SheetHeaderUiModel, _ p: Payment, _ left: Int?, _ offline: Bool, _ l: PasserelleStrings, _ canOpen: Bool
) -> SheetWaitingUiState {
    // Non-breaking spaces keep the masked number on one line.
    let phone = p.phone.replacingOccurrences(of: " ", with: "\u{00A0}")
    let instructions: String = switch p.operator {
    case .mtnMomo: l.instructionsMtnMomo(phone)
    case .orangeMoney: l.instructionsOrangeMoney
    case .wave: l.instructionsWave
    case .mpesa: l.instructionsMpesa(phone)
    default: l.instructionsDefault(phone)
    }
    return SheetWaitingUiState(
        header: header,
        title: l.statusPending,
        instructions: instructions,
        expiry: left.map { l.expiresIn("\($0 / 60):" + String(format: "%02d", $0 % 60)) },
        offline: offline ? l.offline : nil,
        openOperatorLabel: canOpen && p.redirectURL != nil ? p.operator.map { l.openOperator($0.displayName) } : nil,
        checkAgainLabel: l.checkAgain,
        cancelLabel: l.cancel
    )
}

private func done(_ header: SheetHeaderUiModel, _ p: Payment, _ l: PasserelleStrings) -> SheetDoneUiState {
    let outcome: SheetOutcome = switch p.status {
    case .succeeded: .paid
    case .expired: .expired
    default: .failed
    }
    let reason: String? = switch p.failureCode {
    case "insufficient_funds": l.failureInsufficientFunds
    case "rejected_by_user": l.failureRejectedByUser
    case "invalid_account": l.failureInvalidAccount
    case "limit_exceeded": l.failureLimitExceeded
    default: nil
    }
    var summary: [SheetSummaryLineUiModel] = []
    if let r = p.reference { summary.append(.init(label: l.reference, value: r, isNumber: true)) }
    if let op = p.operator { summary.append(.init(label: l.summaryOperator, value: op.displayName)) }
    if !p.phone.trimmingCharacters(in: .whitespaces).isEmpty {
        summary.append(.init(label: l.summaryNumber, value: p.phone, isNumber: true))
    }
    let title: String = switch outcome {
    case .paid: l.statusSucceeded
    case .failed: l.statusFailed
    case .expired: l.statusExpired
    }
    let detail: String = switch outcome {
    case .paid: l.detailSucceeded
    case .expired: l.detailExpired
    case .failed: [reason, l.detailFailed].compactMap { $0 }.joined(separator: " ")
    }
    return SheetDoneUiState(
        header: header,
        outcome: outcome,
        title: title,
        detail: detail,
        summary: summary,
        primaryLabel: outcome == .paid ? l.close : l.retry,
        closeLabel: outcome == .paid ? nil : l.close
    )
}

func brandOf(_ op: Operator) -> SheetOperatorBrand {
    switch op {
    case .mtnMomo: .mtnMomo
    case .orangeMoney: .orangeMoney
    case .wave: .wave
    case .mpesa: .mpesa
    case .airtelMoney: .airtelMoney
    case .moovMoney: .moovMoney
    }
}
