# Passerelle for iOS

A ready made mobile money payment sheet in SwiftUI: operator choice with the operators' own logos, phone number with country prefix, a waiting screen while the customer confirms on their phone, success and failure screens. French and English, light and dark, Dynamic Type, built from the same design system as the rest of [Passerelle](https://github.com/nativia-co/passerelle) and drawn the same as the Android and Flutter SDKs.

![The payment sheet on iOS: operator choice, waiting, paid, dark theme](https://raw.githubusercontent.com/nativia-co/passerelle/main/.github/assets/ios-sheet.png)

> **Status: preview.** The API can still change before 1.0. Feedback is welcome on [issue #11](https://github.com/nativia-co/passerelle/issues/11).

## Install

Swift Package Manager. In Xcode: File > Add Package Dependencies, then `https://github.com/nativia-co/passerelle`. In a `Package.swift`:

```swift
.package(url: "https://github.com/nativia-co/passerelle", branch: "main"),
```

iOS 16 or newer (macOS 14 for previews and tests). No dependency.

## How it works

The app never holds the Passerelle secret key.

1. The sheet sends `{"amount", "currency", "phone", "operator", "reference"}` to **your** backend.
2. Your backend checks the order, calls `POST /v1/payments` with its secret key and an `Idempotency-Key`, and returns the payment JSON unchanged.
3. The sheet follows the payment through `GET /v1/checkout/{id}`, the public view Passerelle serves without a key (amount, status, masked number). It polls every second, then backs off to every five, and survives short network drops.

No PIN is ever typed in the app: the customer confirms in the operator's own prompt or app.

## Use it

```swift
import Passerelle

let backend = HTTPPaymentBackend(
    createURL: URL(string: "https://api.myshop.cm/payments")!, // your endpoint
    passerelleURL: URL(string: "https://pay.myshop.cm/")!,     // your Passerelle server
    headers: { ["Authorization": "Bearer \(await session.token)"] }
)

struct CartView: View {
    @State private var checkout: Checkout?

    var body: some View {
        Button("Payer") {
            checkout = Checkout(amount: 15000, currency: "XAF", merchant: "Boutique Akwa", reference: "CMD-1042")
        }
        .passerellePaymentSheet(checkout: $checkout, backend: backend) { result in
            switch result {
            case let .succeeded(payment): showReceipt(payment)
            case let .failed(payment): showError(payment.failureCode)
            case .expired, .cancelled: break
            }
        }
    }
}
```

Confirm the order on your server from the signed webhook, not from the result: the result tells the app what to show, the webhook tells your backend what happened.

- `Checkout.country` picks the phone format and the default operators (`.cameroon`, `.ivoryCoast`, `.senegal`, `.kenya`). Pass `operators` to choose them yourself.
- `PaymentSheet(controller:onResult:)` is the bare content, to place in your own screen or sheet.
- Implement `PaymentBackend` to use your own API client instead of `HTTPPaymentBackend`.
- The text follows the environment's locale: French for `fr`, English otherwise. Wave and Orange Money pages open through the environment's `openURL`.

## Architecture

The SDK follows the [three-layer UI architecture](https://github.com/gabriel-TheCode/ElectronDS/blob/main/docs/ARCHITECTURE.md), like the Flutter SDK:

- **Design system** (`Sources/Passerelle/DesignSystem`): ten public components, `PasText`, `PasAmount`, `PasButton`, `PasLabel`, `PasPhoneField`, `PasOperatorChoice`, `PasOperatorMark`, `PasCrossing`, `PasBadge` and `PasSummary`, each driven by an enum UI model (`ButtonUiModel.primary(...)`) and reporting what the user does through `on…` closures. Their variants and primitives stay internal. Colours, spacing, type, shapes and motion come from tokens generated from `packages/tokens`, the same source as the website and the other SDKs.
- **Payment sheet feature** (`Sources/Passerelle/Feature/PaymentSheet`): `PaymentSheetController` holds the logic, `presentPaymentSheet` turns its state into finished text (`PaymentSheetUiState`), a mapper turns that into component UI models, `PaymentSheetScreen` lays it out without state, and `PaymentSheet` (the route) connects them.
- **Text** is generated from the Flutter SDK's ARB files, the single source for every SDK, into `Resources/*.lproj`.

You can build your own checkout screen from the same components:

```swift
PasButton(.primary("Payer 15 000 FCFA")) { pay() }
PasCrossing(.status(.joined, accessibilityLabel: "Paiement reçu"))
```

## Operator logos

The sheet shows each operator's own logo so customers recognise their payment method. These logos are trademarks of their owners and are **not** covered by the Apache licence: see [the notice](brand/NOTICE.md). Pass `marks: .neutral` to use Passerelle's neutral marks instead.

## Develop

Open `sdk/ios/Package.swift` in Xcode, or:

```bash
cd sdk/ios
xcodebuild test -scheme Passerelle -destination 'platform=iOS Simulator,name=iPhone 16'
```

The tests cover the controller, the presenter and the mapper, and write a screenshot of every step of the sheet to `screenshots/`, the same scenarios as the Flutter SDK. CI runs them on a macOS runner.

Tokens are generated: change `packages/tokens/tokens/*.json`, then run `node packages/tokens/scripts/build-native.mjs`. Text is generated too: change the ARB files in `sdk/flutter/lib/src/l10n/arb`, then run `node sdk/scripts/strings.mjs`.

Fonts: Lexend and Martian Mono, under the SIL Open Font License (see [licenses](licenses)).
