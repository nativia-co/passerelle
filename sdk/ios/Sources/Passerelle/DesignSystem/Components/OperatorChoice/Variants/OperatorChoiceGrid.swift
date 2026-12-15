import SwiftUI

struct OperatorChoiceGrid: View {
    let options: [OperatorOptionUiModel]
    let selectedIndex: Int?
    let enabled: Bool
    let onOptionSelected: (Int) -> Void
    @PasColors private var colors

    var body: some View {
        VStack(spacing: PasSpace.s4) {
            ForEach(Array(stride(from: 0, to: options.count, by: 2)), id: \.self) { i in
                HStack(spacing: PasSpace.s4) {
                    tile(i)
                    if i + 1 < options.count { tile(i + 1) } else { Color.clear.frame(maxWidth: .infinity) }
                }
            }
        }
    }

    private func tile(_ index: Int) -> some View {
        let on = index == selectedIndex
        let option = options[index]
        return ChoiceTilePrimitive(
            label: option.label,
            token: PasTypeTokens.field.weight(on ? PasTypeTokens.button.weight : PasTypeTokens.field.weight),
            content: colors.text,
            selected: on,
            enabled: enabled,
            background: on ? colors.surface : colors.well,
            ring: on ? colors.focus : colors.focus.opacity(0),
            ringWidth: PasSize.ringFocus,
            corners: PasShapes.input,
            minHeight: PasSize.control,
            horizontalPadding: PasSpace.s5,
            verticalPadding: PasSpace.s3,
            gap: PasSpace.s4,
            onTap: { onOptionSelected(index) }
        ) {
            PasOperatorMark(option.mark)
        }
    }
}
