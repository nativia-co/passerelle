import SwiftUI

/// The payment sheet bound to a `PaymentSheetController`: it follows the controller and turns
/// what the customer does into controller calls and a `PaymentResult`. Place it yourself, or use
/// `.passerellePaymentSheet(...)`.
public struct PaymentSheet: View {
    @ObservedObject private var controller: PaymentSheetController
    private let marks: PasserelleOperatorMarks
    private let canOpenOperator: Bool
    private let onResult: (PaymentResult) -> Void
    @Environment(\.openURL) private var openURL
    @Environment(\.locale) private var locale

    /// `canOpenOperator`: set to false if the app must not leave for the operator's page or app.
    public init(
        controller: PaymentSheetController,
        marks: PasserelleOperatorMarks = .logos,
        canOpenOperator: Bool = true,
        onResult: @escaping (PaymentResult) -> Void
    ) {
        self.controller = controller
        self.marks = marks
        self.canOpenOperator = canOpenOperator
        self.onResult = onResult
    }

    public var body: some View {
        let state = presentPaymentSheet(
            controller.state,
            checkout: controller.checkout,
            strings: PasserelleStrings(locale: locale),
            canOpenOperator: canOpenOperator
        )
        PaymentSheetScreen(state, marks: marks, onEvent: handle)
    }

    private func handle(_ event: PaymentSheetEvent) {
        switch event {
        case let .operatorSelected(i): controller.selectOperator(controller.checkout.operators[i])
        case let .numberChanged(digits): controller.typeNumber(digits)
        case .payClicked: Task { await controller.pay() }
        case .cancelClicked:
            controller.stop()
            onResult(.cancelled(controller.payment))
        case .openOperatorClicked:
            if let url = controller.payment?.redirectURL { openURL(url) }
        case .checkAgainClicked: Task { await controller.refreshNow() }
        case .retryClicked: controller.retry()
        case .closeClicked: onResult(Self.result(of: controller.payment))
        }
    }

    static func result(of p: Payment?) -> PaymentResult {
        guard let p else { return .cancelled(nil) }
        return switch p.status {
        case .succeeded: .succeeded(p)
        case .expired: .expired(p)
        case .failed: .failed(p)
        case .pending: .cancelled(p)
        }
    }
}

public extension View {
    /// Shows the payment sheet over this view while `checkout` is not nil, then calls `onResult`
    /// with how it ended and sets `checkout` back to nil.
    ///
    /// ```swift
    /// .passerellePaymentSheet(checkout: $checkout, backend: backend) { result in ... }
    /// ```
    ///
    /// Confirm the order on your server from the signed webhook, not from this result: the result
    /// tells the app what to show, the webhook tells your backend what happened.
    func passerellePaymentSheet(
        checkout: Binding<Checkout?>,
        backend: PaymentBackend,
        marks: PasserelleOperatorMarks = .logos,
        onResult: @escaping (PaymentResult) -> Void
    ) -> some View {
        modifier(PaymentSheetPresenter(checkout: checkout, backend: backend, marks: marks, onResult: onResult))
    }
}

private struct PaymentSheetPresenter: ViewModifier {
    @Binding var checkout: Checkout?
    let backend: PaymentBackend
    let marks: PasserelleOperatorMarks
    let onResult: (PaymentResult) -> Void
    @State private var controller: PaymentSheetController?

    func body(content: Content) -> some View {
        content
            .pasSheetOverlay(isPresented: controller != nil, onDismiss: { finish(.cancelled(controller?.payment)) }) {
                if let controller {
                    PaymentSheet(controller: controller, marks: marks, onResult: finish)
                }
            }
            .onAppear { if let checkout, controller == nil { controller = PaymentSheetController(checkout: checkout, backend: backend) } }
            .onChange(of: checkout) { new in
                if let new, controller == nil {
                    controller = PaymentSheetController(checkout: new, backend: backend)
                } else if new == nil, let c = controller {
                    c.stop()
                    controller = nil
                }
            }
    }

    private func finish(_ result: PaymentResult) {
        controller?.stop()
        controller = nil
        checkout = nil
        onResult(result)
    }
}
