/// Everything the payment sheet shows, already worded and formatted. The screen only lays it out.
public struct SheetHeaderUiModel: Sendable, Equatable {
    public var caption: String
    public var merchant: String
    public var amountFigures: String
    public var amountUnit: String
    public var amountAccessibilityLabel: String
}

/// Brands the sheet can show, in the sheet's own words.
public enum SheetOperatorBrand: Sendable, Equatable, CaseIterable { case mtnMomo, orangeMoney, wave, mpesa, airtelMoney, moovMoney }

public struct SheetOperatorUiModel: Sendable, Equatable {
    public var name: String
    public var brand: SheetOperatorBrand
}

public struct SheetPhoneUiModel: Sendable, Equatable {
    public var label: String
    public var prefix: String
    public var digits: String
    public var groups: [Int]
    public var hint: String
    public var accessibilityLabel: String
    public var error: String?
}

public enum SheetOutcome: Sendable, Equatable { case paid, failed, expired }

public struct SheetSummaryLineUiModel: Sendable, Equatable {
    public var label: String
    public var value: String
    public var isNumber: Bool = false
}

/// The customer chooses the operator and types the number.
public struct SheetEntryUiState: Sendable, Equatable {
    public var header: SheetHeaderUiModel
    /// Nil when there is only one operator: nothing to choose.
    public var operatorsLabel: String?
    public var operators: [SheetOperatorUiModel]
    public var selectedOperator: Int?
    public var phone: SheetPhoneUiModel
    public var payLabel: String
    public var canPay: Bool
    public var cancelLabel: String
    /// The request is on its way: nothing can be changed.
    public var busy: Bool
    public var pinNotice: String
}

/// The customer confirms on their phone.
public struct SheetWaitingUiState: Sendable, Equatable {
    public var header: SheetHeaderUiModel
    public var title: String
    public var instructions: String
    public var expiry: String?
    public var offline: String?
    /// Set when the operator needs its own page or app (Wave, Orange Money).
    public var openOperatorLabel: String?
    public var checkAgainLabel: String
    public var cancelLabel: String
}

/// Paid, failed or expired.
public struct SheetDoneUiState: Sendable, Equatable {
    public var header: SheetHeaderUiModel
    public var outcome: SheetOutcome
    public var title: String
    public var detail: String
    public var summary: [SheetSummaryLineUiModel]
    /// "Close" when paid, "Try again" otherwise.
    public var primaryLabel: String
    /// The second button, "Close", when the primary one is "Try again".
    public var closeLabel: String?
}

public enum PaymentSheetUiState: Sendable, Equatable {
    case entry(SheetEntryUiState)
    case waiting(SheetWaitingUiState)
    case done(SheetDoneUiState)

    public var header: SheetHeaderUiModel {
        switch self {
        case let .entry(s): s.header
        case let .waiting(s): s.header
        case let .done(s): s.header
        }
    }

    /// Which step is showing, for the step transition.
    var step: Int {
        switch self {
        case .entry: 0
        case .waiting: 1
        case .done: 2
        }
    }
}

/// What the customer did on the sheet.
public enum PaymentSheetEvent: Sendable, Equatable {
    case operatorSelected(Int)
    case numberChanged(String)
    case payClicked, cancelClicked, openOperatorClicked, checkAgainClicked, retryClicked, closeClicked
}
