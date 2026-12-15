import SwiftUI

/// A bottom sheet surface: the grabber, then the content, scrolling when it does not fit.
/// The surface alone, so previews and screenshot tests can draw it; `pasSheetOverlay` presents it.
public struct PasSheet<Content: View>: View {
    private let content: Content
    @PasColors private var colors

    public init(@ViewBuilder content: () -> Content) { self.content = content() }

    public var body: some View {
        // Fits when it can; scrolls on short screens or large text.
        ViewThatFits(in: .vertical) {
            inner
            ScrollView { inner }
        }
        .frame(maxWidth: .infinity)
        .background(PasCornerShape(corners: PasShapes.sheet).fill(colors.surface).ignoresSafeArea(edges: .bottom))
    }

    private var inner: some View {
        VStack(alignment: .leading, spacing: 0) {
            PasCornerShape(corners: PasShapes.badge)
                .fill(colors.lineStrong)
                .frame(width: PasSize.grabberWidth, height: PasSize.grabberHeight)
                .frame(maxWidth: .infinity)
            Spacer().frame(height: PasSpace.s6)
            content
        }
        .padding(.horizontal, PasSpace.s6)
        .padding(.top, PasSpace.s5)
        .padding(.bottom, PasSpace.s6)
    }
}

/// Cross-fades between steps keyed by `step`: in 377 ms, out 233 ms.
public struct PasStepSwitcher<Content: View>: View {
    private let step: AnyHashable
    private let content: Content

    public init(step: AnyHashable, @ViewBuilder content: () -> Content) {
        self.step = step
        self.content = content()
    }

    public var body: some View {
        ZStack(alignment: .top) {
            content
                .id(step)
                .transition(.asymmetric(
                    insertion: .opacity.animation(.easeInOut(duration: PasDuration.stepIn)),
                    removal: .opacity.animation(.easeInOut(duration: PasDuration.stepOut))
                ))
        }
    }
}

public extension View {
    /// Shows `sheet` over this view on the scrim, sliding up from the bottom, while `isPresented` is true.
    func pasSheetOverlay<Sheet: View>(isPresented: Bool, onDismiss: @escaping () -> Void, @ViewBuilder sheet: () -> Sheet) -> some View {
        modifier(PasSheetOverlay(isPresented: isPresented, onDismiss: onDismiss, sheet: sheet()))
    }
}

private struct PasSheetOverlay<Sheet: View>: ViewModifier {
    let isPresented: Bool
    let onDismiss: () -> Void
    let sheet: Sheet
    @PasColors private var colors

    func body(content: Content) -> some View {
        content.overlay {
            ZStack(alignment: .bottom) {
                if isPresented {
                    colors.scrim
                        .ignoresSafeArea()
                        .onTapGesture(perform: onDismiss)
                        .transition(.opacity)
                    sheet
                        .frame(maxWidth: PasSize.sheetMaxWidth)
                        .transition(.move(edge: .bottom))
                }
            }
            .animation(PasEasing.out(PasDuration.stepIn), value: isPresented)
        }
    }
}
