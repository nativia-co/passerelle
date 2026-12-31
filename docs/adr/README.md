# Architecture decision records

Short records of decisions that shape the code, so contributors know why things are the way they are. Add one when a choice is hard to reverse. Template: context, decision, consequences.

| # | Decision | Status |
| --- | --- | --- |
| [0001](0001-monorepo.md) | npm workspaces monorepo with TypeScript project references | accepted |
| [0002](0002-hexagonal-core.md) | Hexagonal core: domain and engine depend only on ports | accepted |
| [0003](0003-web-components.md) | Web Components with Lit for the UI | accepted |
| [0004](0004-design-tokens.md) | W3C design tokens, built without dependencies | accepted |
| [0005](0005-no-pin-on-the-web.md) | No PIN entry on any web page | accepted |
| [0006](0006-anti-slop.md) | A written anti-slop list is binding | accepted |
| [0007](0007-connector-ids.md) | Connector ids by operator and country | accepted |
| [0008](0008-identity-two-banks.md) | Identity: the two banks, cobalt, Lexend and Martian Mono | accepted |
| [0009](0009-three-layer-ui.md) | Three layer UI on every platform, and its web form | accepted |
| [0010](0010-ui-and-elements.md) | Two web packages: `ui` (design system) and `elements` (drop-in features) | accepted |
| [0011](0011-shared-contracts.md) | Shared contracts, generated for every platform | accepted |
| [0012](0012-versioning-and-stability.md) | Versioning and API stability | accepted |
| [0013](0013-rfcs-and-governance.md) | RFCs, governance and connector maturity | accepted |
| [0014](0014-state-machine-v2.md) | Transaction state machine v2: `unconfirmed` and a transition log | accepted |
| [0015](0015-account-everywhere.md) | An account id on every record | accepted |
| [0016](0016-webhook-delivery.md) | Webhook delivery contract | accepted |
| [0017](0017-reconciliation.md) | Payment reconciliation: cases, atomic resolutions and sealed reports | proposed — pending evaluation |
| [0018](0018-reconciliation-package.md) | Reconciliation policy in its own package, contracts in core | proposed — pending evaluation |
| [0019](0019-save-before-sending.md) | Save a transaction before calling the operator | accepted |
| [0020](0020-look-after-other-servers.md) | Look after the transactions of other servers | accepted |
