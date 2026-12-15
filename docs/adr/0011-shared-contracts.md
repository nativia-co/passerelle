# 0011. Shared contracts, generated for every platform

**Context.** The same things must be identical on the server, the web and three mobile SDKs: API objects and errors, colours and sizes, customer copy (what to do on the phone, per operator), operator data, and the states a checkout goes through. Kotlin Multiplatform would share code between Android and iOS only, and would keep iOS and Flutter contributors away. The SDK logic is thin; the contracts are what must not drift.

**Decision.** Share contracts, not code. Each contract has one source in the repository and is generated for every platform:

| Contract | Source | Generated into |
| --- | --- | --- |
| HTTP API, objects, errors, webhook events | `spec/openapi.yaml` | TypeScript types for the server; DTOs for Kotlin, Swift and Dart. The server is tested against the spec |
| Design tokens | `packages/tokens` (W3C format, [0004](0004-design-tokens.md)) | CSS, TypeScript, Compose, SwiftUI, Dart |
| Customer copy, French first, with plurals and parameters | `design/content/` (ICU MessageFormat) | `strings.xml`, iOS String Catalog, Flutter ARB, web JSON |
| Operator registry: name, country, prefixes, colour, logo, instructions, capabilities | `design/operators/` | Server, connectors, every SDK |
| Checkout state machine and UI state fixtures | `spec/checkout-states.json`, `spec/fixtures/` | Tests and reference screenshots of every SDK |

Only DTOs are generated for SDKs; their public, idiomatic API stays hand written. Generated files are committed, and CI fails if they differ from a fresh generation. The simulator is the shared conformance bench: every SDK runs the same scenarios (success, decline, insufficient funds, expiry, duplicate webhook).

**Consequences.** One generator to maintain under `tools/codegen`. The token script either gains outputs or moves to Style Dictionary, as [0004](0004-design-tokens.md) planned once outputs multiply. Files move gradually; no big bang. CI jobs run per path, so an Android contributor does not run Flutter.

**Status.** Accepted. Implemented for copy, operators and checkout states ([design/](../../design/README.md), `tools/codegen`); tokens already had their generator. Swift copy follows when the iOS SDK lands.
