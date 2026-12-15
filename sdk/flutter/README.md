# Passerelle for Flutter

A ready made mobile money payment sheet for Flutter: operator choice with the operators' own logos, phone number with country prefix, a waiting screen while the customer confirms on their phone, success and failure screens. French and English, light and dark, built from the same design system as the rest of [Passerelle](https://github.com/nativia-co/passerelle) and identical to the Android SDK.

![The payment sheet: operator choice, waiting, paid, dark theme](https://raw.githubusercontent.com/nativia-co/passerelle/main/.github/assets/flutter-sheet.png)

> **Status: preview.** The API can still change before 1.0. Feedback is welcome on [issue #11](https://github.com/nativia-co/passerelle/issues/11).

## Install

Not on pub.dev yet. Until then, add it from Git:

```yaml
dependencies:
  passerelle:
    git:
      url: https://github.com/nativia-co/passerelle.git
      path: sdk/flutter
```

Flutter 3.38 or newer. Android, iOS, web and desktop: the package has no platform code.

## How it works

The app never holds the Passerelle secret key.

1. The sheet sends `{"amount", "currency", "phone", "operator", "reference"}` to **your** backend.
2. Your backend checks the order, calls `POST /v1/payments` with its secret key and an `Idempotency-Key`, and returns the payment JSON unchanged.
3. The sheet follows the payment through `GET /v1/checkout/{id}`, the public view Passerelle serves without a key (amount, status, masked number). It polls every second, then backs off to every five, and survives short network drops.

No PIN is ever typed in the app: the customer confirms in the operator's own prompt or app.

## Use it

```dart
import 'package:passerelle/passerelle.dart';

final backend = HttpPaymentBackend(
  createUrl: Uri.parse('https://api.myshop.cm/payments'), // your endpoint
  passerelleUrl: Uri.parse('https://pay.myshop.cm/'),     // your Passerelle server
  headers: () => {'Authorization': 'Bearer ${session.token}'},
);

final result = await showPaymentSheet(
  context,
  checkout: const Checkout(amount: 15000, currency: 'XAF', merchant: 'Boutique Akwa', reference: 'CMD-1042'),
  backend: backend,
  onOpenUrl: (url) => launchUrl(url), // url_launcher, for Wave and Orange Money pages
);

switch (result) {
  case PaymentSucceeded(:final payment): showReceipt(payment);
  case PaymentFailed(:final payment): showError(payment.failureCode);
  case PaymentExpired() || PaymentCancelled(): break;
}
```

Confirm the order on your server from the signed webhook, not from the result: the result tells the app what to show, the webhook tells your backend what happened.

- `Checkout.country` picks the phone format and the default operators (`Country.cameroon`, `ivoryCoast`, `senegal`, `kenya`). Pass `operators` to choose them yourself.
- `PaymentSheet(controller: ..., onResult: ...)` is the bare content, to place in your own screen or sheet.
- Implement `PaymentBackend` to use your own API client instead of `HttpPaymentBackend`.
- The text follows the app's locale: French for `fr`, English otherwise.

## Architecture

The SDK follows the [three-layer UI architecture](https://github.com/gabriel-TheCode/ElectronDS/blob/main/docs/ARCHITECTURE.md):

- **Design system** (`lib/src/design`): ten public components, `PasText`, `PasAmount`, `PasButton`, `PasLabel`, `PasPhoneField`, `PasOperatorChoice`, `PasOperatorMark`, `PasCrossing`, `PasBadge` and `PasSummary`, each driven by a sealed UI model (`ButtonUiModel.primary(...)`) and reporting what the user does through `on…` callbacks. Their variants and primitives stay private to the package. Colours, spacing, type, shapes and motion come from tokens generated from `packages/tokens`, the same source as the website.
- **Payment sheet feature** (`lib/src/feature/payment_sheet`): `PaymentSheetController` holds the logic, `presentPaymentSheet` turns its state into finished text (`PaymentSheetUiState`), a mapper turns that into component UI models, `PaymentSheetScreen` lays it out without state, and `PaymentSheet` (the route) connects them.
- **Text** comes from `design/content/payment-sheet.*.arb` at the repository root, shared with Android and iOS, and is generated into `lib/src/l10n/arb`.

You can build your own checkout screen from the same components:

```dart
PasButton(const ButtonUiModel.primary('Payer 15 000 FCFA'), onClick: pay);
PasCrossing(const CrossingUiModel.status(PasCrossingState.joined, accessibilityLabel: 'Paiement reçu'));
```

## Operator logos

The sheet shows each operator's own logo so customers recognise their payment method. These logos are trademarks of their owners and are **not** covered by the Apache licence: they live apart in `assets/brand/` with [a notice](brand/NOTICE.md). Pass `operatorLogo: null` to use Passerelle's neutral marks instead, or your own builder.

## Try it with the simulator

```bash
npx @nativia/passerelle dev        # on your computer
cd sdk/flutter/example
flutter create --platforms=android,ios .   # once, to add the platform folders
flutter run
```

The example pays against the simulator (`10.0.2.2:8787` on the Android emulator, `localhost:8787` on the iOS simulator). It uses the simulator's dev key in place of a backend, which a real app must never do. Phone numbers ending in `0000` succeed, `0001` lack funds: `npx @nativia/passerelle scenarios` lists them all.

## Develop

```bash
flutter test                                                   # logic and screenshot tests
flutter test --update-goldens test/sheet_screenshots_test.dart # rewrite the screenshots
```

Screenshots are rendered by the test suite into `screenshots/` and compared on every change: every step of the sheet, and every component in light, dark and at 1.5x text size.

Tokens are generated: change `packages/tokens/tokens/*.json`, then run `node packages/tokens/scripts/build-native.mjs`. Text is generated too: change `design/content/payment-sheet.*.arb`, run `node tools/codegen/generate.mjs` from the repository root, then `flutter gen-l10n`. The operator list (`lib/src/operator.g.dart`) comes from `design/operators/operators.json` the same way.

Fonts: Lexend and Martian Mono, under the SIL Open Font License (see [licenses](licenses)).
