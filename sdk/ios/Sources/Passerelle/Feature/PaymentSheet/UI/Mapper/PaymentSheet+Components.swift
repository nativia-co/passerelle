/// How the sheet draws operators: their own logos, or Passerelle's neutral marks.
public enum PasserelleOperatorMarks: Sendable, Equatable { case logos, neutral }

// Feature UI models to design-system UI models. Pure functions, tested branch by branch.

extension SheetHeaderUiModel {
    func toCaption() -> TextUiModel { .plain(caption, style: .caption, tone: .muted) }
    func toMerchant() -> TextUiModel { .plain(merchant, style: .leadStrong, heading: true) }
    func toAmount() -> AmountUiModel {
        .display(figures: amountFigures, unit: amountUnit, accessibilityLabel: amountAccessibilityLabel)
    }
}

extension SheetEntryUiState {
    func toOperatorsLabel() -> LabelUiModel? { operatorsLabel.map { .field($0) } }

    func toOperatorChoice(_ marks: PasserelleOperatorMarks) -> OperatorChoiceUiModel {
        .grid(
            options: operators.enumerated().map { i, op in
                OperatorOptionUiModel(label: op.name, mark: op.brand.toMark(marks, selected: i == selectedOperator))
            },
            selectedIndex: selectedOperator,
            enabled: !busy
        )
    }

    func toPhoneField() -> PhoneFieldUiModel {
        .national(
            label: phone.label,
            prefix: phone.prefix,
            digits: phone.digits,
            groups: phone.groups,
            accessibilityLabel: phone.accessibilityLabel,
            hint: phone.hint,
            error: phone.error,
            enabled: !busy
        )
    }

    func toPayButton() -> ButtonUiModel { .primary(payLabel, enabled: canPay) }
    func toCancelButton() -> ButtonUiModel { .secondary(cancelLabel, enabled: !busy) }
    func toPinNotice() -> TextUiModel { .plain(pinNotice, style: .caption, tone: .muted, align: .center) }
}

extension SheetWaitingUiState {
    func toCrossing() -> CrossingUiModel { .status(.waiting, accessibilityLabel: title) }
    func toTitle() -> TextUiModel { .plain(title, style: .title, align: .center, announce: true) }
    func toInstructions() -> TextUiModel { .plain(instructions, tone: .muted, align: .center) }
    func toExpiry() -> BadgeUiModel? { expiry.map { .text($0) } }
    func toOffline() -> TextUiModel? { offline.map { .plain($0, style: .caption, tone: .muted, align: .center) } }
    func toOpenOperatorButton() -> ButtonUiModel? { openOperatorLabel.map { .primary($0) } }
    func toCheckAgainButton() -> ButtonUiModel { .secondary(checkAgainLabel) }
    func toCancelButton() -> ButtonUiModel { .quiet(cancelLabel) }
}

extension SheetDoneUiState {
    func toCrossing() -> CrossingUiModel {
        let state: PasCrossingState = switch outcome {
        case .paid: .joined
        case .failed: .parted
        case .expired: .faded
        }
        return .status(state, accessibilityLabel: title)
    }

    func toTitle() -> TextUiModel { .plain(title, style: .title, align: .center, announce: true) }
    func toDetail() -> TextUiModel { .plain(detail, tone: .muted, align: .center) }
    func toSummary() -> SummaryUiModel {
        .receipt(summary.map { SummaryRowUiModel(label: $0.label, value: $0.value, style: $0.isNumber ? .number : .strong) })
    }
    func toPrimaryButton() -> ButtonUiModel { .primary(primaryLabel) }
    func toCloseButton() -> ButtonUiModel? { closeLabel.map { .secondary($0) } }
}

extension SheetOperatorBrand {
    func toBrand() -> PasOperatorBrand {
        switch self {
        case .mtnMomo: .mtnMomo
        case .orangeMoney: .orangeMoney
        case .wave: .wave
        case .mpesa: .mpesa
        case .airtelMoney: .airtelMoney
        case .moovMoney: .moovMoney
        }
    }

    func toMark(_ marks: PasserelleOperatorMarks, selected: Bool) -> OperatorMarkUiModel {
        switch marks {
        case .logos: .logo(toBrand())
        case .neutral: .neutral(toBrand(), raised: !selected)
        }
    }
}
