import SwiftUI

/// The payment sheet, stateless: it lays out `state` and reports what the customer does.
public struct PaymentSheetScreen: View {
    private let state: PaymentSheetUiState
    private let marks: PasserelleOperatorMarks
    private let onEvent: (PaymentSheetEvent) -> Void

    public init(_ state: PaymentSheetUiState, marks: PasserelleOperatorMarks = .logos, onEvent: @escaping (PaymentSheetEvent) -> Void) {
        self.state = state
        self.marks = marks
        self.onEvent = onEvent
    }

    public var body: some View {
        PasSheet {
            VStack(alignment: .leading, spacing: 0) {
                SheetHeader(header: state.header)
                Spacer().frame(height: PasSpace.s6)
                PasStepSwitcher(step: state.step) {
                    switch state {
                    case let .entry(s): SheetEntry(state: s, marks: marks, onEvent: onEvent)
                    case let .waiting(s): SheetWaiting(state: s, onEvent: onEvent)
                    case let .done(s): SheetDone(state: s, onEvent: onEvent)
                    }
                }
            }
        }
    }
}

private struct SheetHeader: View {
    let header: SheetHeaderUiModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PasText(header.toCaption())
            PasText(header.toMerchant())
            Spacer().frame(height: PasSpace.s5)
            PasAmount(header.toAmount())
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct SheetEntry: View {
    let state: SheetEntryUiState
    let marks: PasserelleOperatorMarks
    let onEvent: (PaymentSheetEvent) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let label = state.toOperatorsLabel() {
                PasLabel(label)
                PasOperatorChoice(state.toOperatorChoice(marks)) { onEvent(.operatorSelected($0)) }
                Spacer().frame(height: PasSpace.s6)
            }
            PasPhoneField(state.toPhoneField(), onValueChange: { onEvent(.numberChanged($0)) }, onSubmit: { onEvent(.payClicked) })
            Spacer().frame(height: PasSpace.s7)
            PasButton(state.toPayButton()) { onEvent(.payClicked) }
            Spacer().frame(height: PasSpace.s4)
            PasButton(state.toCancelButton()) { onEvent(.cancelClicked) }
            Spacer().frame(height: PasSpace.s6)
            PasText(state.toPinNotice()).frame(maxWidth: .infinity)
        }
    }
}

private struct SheetWaiting: View {
    let state: SheetWaitingUiState
    let onEvent: (PaymentSheetEvent) -> Void

    var body: some View {
        VStack(spacing: 0) {
            PasCrossing(state.toCrossing())
            Spacer().frame(height: PasSpace.s6)
            PasText(state.toTitle())
            Spacer().frame(height: PasSpace.s4)
            PasText(state.toInstructions())
            if let expiry = state.toExpiry() {
                Spacer().frame(height: PasSpace.s5)
                PasBadge(expiry)
            }
            if let offline = state.toOffline() {
                Spacer().frame(height: PasSpace.s4)
                PasText(offline)
            }
            Spacer().frame(height: PasSpace.s7)
            if let open = state.toOpenOperatorButton() {
                PasButton(open) { onEvent(.openOperatorClicked) }
                Spacer().frame(height: PasSpace.s4)
            }
            PasButton(state.toCheckAgainButton()) { onEvent(.checkAgainClicked) }
            Spacer().frame(height: PasSpace.s4)
            PasButton(state.toCancelButton()) { onEvent(.cancelClicked) }
        }
        .frame(maxWidth: .infinity)
    }
}

private struct SheetDone: View {
    let state: SheetDoneUiState
    let onEvent: (PaymentSheetEvent) -> Void

    var body: some View {
        VStack(spacing: 0) {
            PasCrossing(state.toCrossing())
            Spacer().frame(height: PasSpace.s6)
            PasText(state.toTitle())
            Spacer().frame(height: PasSpace.s4)
            PasText(state.toDetail())
            Spacer().frame(height: PasSpace.s6)
            PasSummary(state.toSummary())
            Spacer().frame(height: PasSpace.s7)
            PasButton(state.toPrimaryButton()) { onEvent(state.outcome == .paid ? .closeClicked : .retryClicked) }
            if let close = state.toCloseButton() {
                Spacer().frame(height: PasSpace.s4)
                PasButton(close) { onEvent(.closeClicked) }
            }
        }
        .frame(maxWidth: .infinity)
    }
}
