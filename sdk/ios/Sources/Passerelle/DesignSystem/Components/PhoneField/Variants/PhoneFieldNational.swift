import SwiftUI

struct PhoneFieldNational: View {
    let label: String
    let prefix: String
    let digits: String
    let groups: [Int]
    let accessibilityLabel: String
    let hint: String?
    let error: String?
    let enabled: Bool
    let onValueChange: (String) -> Void
    let onSubmit: () -> Void

    @PasColors private var colors
    @FocusState private var focused: Bool
    @State private var nudges = 0

    private var state: PasFieldState { error != nil ? .error : focused ? .focused : .idle }

    var body: some View {
        let well = state.well(colors)
        VStack(alignment: .leading, spacing: 0) {
            PasLabel(.field(label, state: state))
            WellPrimitive(
                background: well.background,
                ring: well.ring,
                ringWidth: well.ringWidth,
                corners: PasShapes.input,
                minHeight: PasSize.control,
                padding: PasSpace.s6,
                nudges: nudges,
                nudgeDistance: PasSize.nudge
            ) {
                Text(prefix)
                    .pasType(PasTypeTokens.field)
                    .foregroundStyle(focused || !digits.isEmpty ? colors.text : colors.textMuted)
                Spacer().frame(width: PasSpace.s4)
                TextField("", text: Binding(
                    get: { DigitGroups.format(digits, groups) },
                    set: { onValueChange($0.filter(\.isASCIIDigit)) }
                ))
                .pasType(PasTypeTokens.field)
                .foregroundStyle(colors.text)
                .tint(colors.focus)
                .focused($focused)
                .disabled(!enabled)
                .submitLabel(.done)
                .onSubmit(onSubmit)
                .textContentType(.telephoneNumber)
                #if os(iOS)
                .keyboardType(.phonePad)
                #endif
                .accessibilityLabel(accessibilityLabel)
            }
            if let note = error ?? hint {
                PasText(.plain(note, style: .caption, tone: error != nil ? .danger : .muted, emphasis: error != nil))
                    .padding(.top, PasSpace.s4)
            }
        }
        .onChange(of: error) { new in
            if new != nil { nudges += 1 }
        }
    }
}
