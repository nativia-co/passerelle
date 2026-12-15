# design/: one source for every platform

What a customer sees must be the same on the web checkout and in the Android, iOS and Flutter sheets. So it is written once, here, and generated into each platform ([ADR 0011](../docs/adr/0011-shared-contracts.md)).

| Source | What | Generated into |
| --- | --- | --- |
| [`content/payment-sheet.*.arb`](content) | Copy of the native payment sheet, French first | `sdk/flutter/lib/src/l10n/arb/*.arb`, `sdk/android/.../res/values*/strings.xml` |
| [`content/web-checkout.*.arb`](content) | Copy of `pas-checkout` | `packages/ui/src/internal/copy.generated.ts` |
| [`operators/operators.json`](operators/operators.json) | Operators: API id, name, colour token | `packages/core` and `packages/ui` (TypeScript), `Operator.kt`, `operator.g.dart` |
| [`../packages/tokens/tokens`](../packages/tokens/tokens) | Design tokens (W3C format) | CSS and TypeScript (`packages/tokens`), Dart and Swift (`build-native.mjs`) |
| [`../spec/openapi.yaml`](../spec/openapi.yaml) | The HTTP API | Checked against the operators and statuses above |
| [`../spec/checkout-states.json`](../spec/checkout-states.json) | The states of a checkout, their copy keys, and fixtures to render them | Checked by `tools/codegen/codegen.test.mjs` |

## Changing a text, an operator, a state

1. Edit the source file here. Copy is [ARB](https://github.com/google/app-resource-bundle) with ICU placeholders (`{phone}`); add the key to every language.
2. Run `npm run codegen` (or `node tools/codegen/generate.mjs`). It rewrites the generated files; never edit those by hand.
3. Commit the source and the generated files together. CI runs `node tools/codegen/generate.mjs --check` and fails if they differ.

Extensions in the template ARB (`@key`): `x-android` keeps an existing Android resource name, `x-platforms` limits a message to some SDKs. Flutter never sees them.

Writing rules for customer copy: French first, short sentences, never ask for a PIN ([ADR 0005](../docs/adr/0005-no-pin-on-the-web.md)), and the [anti-slop list](../docs/design/anti-slop.md).
