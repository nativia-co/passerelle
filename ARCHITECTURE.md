# Architecture

Passerelle is an npm workspaces monorepo. Each package has one job and depends only on the packages below it. The decisions behind this layout are recorded in [docs/adr](docs/adr).

```mermaid
flowchart TB
    CLI["passerelle<br/>(command line)"] --> SRV["server<br/>HTTP API, webhooks"]
    CLI --> CON["connectors<br/>MTN, Orange, Wave, M-Pesa"]
    CLI --> SIM["simulator<br/>offline operators"]
    CLI --> DASH["dashboard<br/>dev pages"]
    SRV --> CORE["core<br/>domain, ports, engine"]
    CON --> CORE
    SIM --> CORE
    DASH --> UI["ui<br/>Web Components"]
    SITE["apps/site"] --> UI
    UI --> TOK["tokens<br/>design tokens"]
    UI -. "money only" .-> CORE
```

## Business logic: a hexagon

`packages/core` holds the domain and nothing else. It does no network or disk I/O of its own.

| Layer | Where | What |
| --- | --- | --- |
| Domain | `core/src/domain` | `Transaction`, statuses, failure codes, money (ISO 4217 minor units), phone numbers, errors |
| Ports | `core/src/ports` | `Connector` (an operator), `Store`, `EventPublisher`, `HttpRoute`, `Logger` |
| Application | `core/src/application/engine.ts` | The use cases: create, follow, refresh, expire, emit |
| Adapters | other packages | Connectors, the simulator, the HTTP server, the webhook dispatcher, `MemoryStore`, `SqliteStore` (`@nativia/passerelle-core/sqlite`, on `node:sqlite`) |

Rules the engine guarantees, whatever the adapters:

- **One debit per Idempotency-Key.** The key is reserved in the store before the operator is called (`reserveIdempotency`), then linked to the transaction. Concurrent duplicates get `409`, later ones get the first transaction back.
- **Never guess an outcome.** At its delay, a pending transaction gets a last status check. If the operator has not confirmed a final status, it becomes `unconfirmed` (one event), keeps being checked during the reconciliation window, and only the operator decides the final status ([ADR 0014](docs/adr/0014-state-machine-v2.md)).
- **A history that cannot be rewritten.** Every status change appends a `Transition` in the same atomic step as the compare and set. SQLite triggers refuse updates and deletes on that table.
- **An account on every record.** Transactions, transitions and idempotency keys carry `account_id`; lists and keys are scoped by account ([ADR 0015](docs/adr/0015-account-everywhere.md)). The server maps its API key to one account, `acct_default` by default.
- **One final event per transaction.** Every status change goes through `Store.saveIfStatus(tx, expected, transition)`, a compare and set on the current status. A poll, a manual refresh and the timer can race; only the winner writes its transition and emits.
- **No unsafe retry.** A failed initiation is retried only if the connector declares `idempotentInitiate` (the operator deduplicates on our reference).
- **Resumable.** `engine.resume()` restarts the follow-up of every pending transaction after a restart, for persistent stores.
- **Exact money.** Amounts are integers in the ISO 4217 minor unit; conversions use `toMajorString` and `toWholeMajor`, never floating point.

Test-only behaviour stays out of the engine. The webhook scenarios (duplicate, late) live in a `ScenarioWebhookPublisher` in the simulator package that wraps the real publisher; the simulator's HTTP controls are `HttpRoute`s that the server mounts without knowing what they are.

## Security boundaries

- The secret API key is checked on every `/v1` route except the ones a route marks `public`.
- Customer pages (`/checkout/:id`) never receive a key. They read `GET /v1/checkout/:id`, a public view without metadata, without operator references, with a masked number.
- No page ever asks for a mobile money PIN. The PIN is typed on the phone, in the operator's own prompt.
- The developer dashboard receives the test key and is served by `passerelle dev` only, never by `passerelle start`.

## One source, every platform

Customer copy, the operator list, the checkout states and the design tokens are written once and generated into the server, the Web Components and each SDK ([ADR 0011](docs/adr/0011-shared-contracts.md)). Sources live in [design/](design/README.md) and [spec/](spec); `npm run codegen` rewrites the generated files and CI fails when they are out of date.

## Interface: tokens, then components, then pages

```
tokens/primitives.json      raw values: palette, √φ type scale, Fibonacci space, durations
tokens/semantic.*.json      meaning per theme: bg, text, success, pending, control-border...
        │  scripts/build.mjs (no dependency)
        ▼
dist/tokens.css             --pas-* custom properties, light and dark
dist/index.js, index.d.ts   the same values for JavaScript and TypeScript
        │
        ▼
packages/ui                 <pas-*> Web Components (Lit). They read semantic tokens only.
        │
        ▼
dashboard, site, SDKs       pages compose components; they add layout, never new colours
```

Components are polymorphic where it helps (`pas-button` renders a link when given `href`; `pas-text` and `pas-surface` take `variant` for the look and `as` for the element) and register themselves when imported. Design rules: [docs/design/README.md](docs/design/README.md).

## Adding things

| To add | Do |
| --- | --- |
| An operator | A class implementing `Connector` in `packages/connectors`. See [docs/writing-a-connector.md](docs/writing-a-connector.md) |
| A database | A class implementing `Store`, with atomic `saveIfStatus` (status and transition together) and `reserveIdempotency`, scoped by account. Add it to the contract suite in `core/src/adapters/store.test.ts` |
| A destination for events (queue, audit log) | A class implementing `EventPublisher`, passed in `publishers` |
| An endpoint | An `HttpRoute`, passed to the server in `routes` |
| A component | A file in `packages/ui/src/components`, using semantic tokens only, with an entry in the gallery |
