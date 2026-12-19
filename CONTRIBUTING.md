# Contributing to Passerelle

Thank you for helping make mobile money easy to integrate for every developer. Issues, discussions and pull requests are welcome **in English or in French**.

## Ways to help

- **Write a connector** for an operator and country you know: see [docs/writing-a-connector.md](docs/writing-a-connector.md). This is the most valuable contribution.
- **Test against a real sandbox** and report what differs from the docs.
- **Add a simulator scenario** you met in production (a strange error, a slow network).
- **Add phone prefixes** for your country in `packages/core/src/domain/phone.ts`, with a source.
- **Improve the docs** or translate them.
- **Pick an issue** labeled `good first issue` or `help wanted`.

## Claiming an issue

To avoid two people doing the same work:

- **Say you are taking it.** Comment on the issue before you start coding; a maintainer will assign it to you.
- **An assigned issue is reserved.** If an issue is assigned to someone else, ask them on the issue before writing code for it.
- **A claim expires.** Without any sign of activity (a comment, a draft pull request, a pushed branch) for about 7 days, a maintainer may unassign the issue and anyone can pick it up. If you need more time, just say so.
- **An unassigned issue goes to the first correct pull request.**
- **Issues split by country or operator** (phone prefixes, connectors...) are claimed one country or operator at a time, so several people can work on the same issue.

## Development

Requirements: Node.js 22 or newer. No operator account is needed.

```bash
git clone https://github.com/nativia-co/passerelle.git
cd passerelle
npm install
npm test        # build + all tests
npm run lint    # Biome: formatting and lint rules
npm run dev     # simulator and dashboard on http://localhost:8787
```

Project layout (an npm workspaces monorepo, see [ARCHITECTURE.md](ARCHITECTURE.md)):

```
packages/core/         domain, ports and the engine (no I/O of its own)
packages/connectors/   one folder per real operator
packages/simulator/    fake operators, scenarios, test helpers
packages/server/       HTTP API and signed webhooks
packages/client/       the JavaScript client of the HTTP API
packages/passerelle/   the `passerelle` command
packages/tokens/       design tokens (W3C format)
packages/ui/           Web Components (Lit)
packages/dashboard/    simulator dashboard and customer page
apps/site/             the website (GitHub Pages)
spec/openapi.yaml      the Open Mobile Money API contract
docs/adr/              architecture decision records
rfcs/                  proposals that change the public API, discussed before any code
docs/design/           design rules, including the anti-slop list
```

Tests live next to the code they test (`*.test.ts`) and run with `node:test`.

## Pull requests

1. Open an issue first for large changes, so we agree on the approach. A change to the public API (a route, an error type, a webhook event, the `Connector` contract) also needs an [RFC](rfcs/README.md).
2. Keep pull requests focused: one connector or one fix at a time.
3. Start the title with the kind of change and the part it touches ([Conventional Commits](https://www.conventionalcommits.org)): `feat(core): add Kenya phone prefixes`, `fix(connectors): ...`, `docs(mpesa): ...`. Also `test`, `ci`, `refactor` and `chore`.
4. Add tests. Connectors are tested with a mocked `fetch`, never with real credentials.
5. Run `npm test` and `npm run lint` before pushing. CI runs both on Node 22.
6. Never commit API keys, tokens or real customer phone numbers. Use the simulator numbers.
7. Explain in the description what you tested and against which sandbox.

## Rules for payment code

- Passerelle never holds funds and never stores PINs.
- A retried request must never create a second debit: use deterministic references. Set `idempotentInitiate` on your connector only if the operator really deduplicates on that reference; otherwise the engine will not retry.
- Amounts are integers in the ISO 4217 minor unit. Convert with `toMajorString` or `toWholeMajor` from the core, never with floating point.
- Map every operator error to a normalized `FailureCode`; keep the raw message in `failure_message`.
- Errors that may succeed on retry (5xx, 429, network) are `retryable`; the rest are not.

## Rules for interface code and copy

Read [docs/design/README.md](docs/design/README.md) and [docs/design/anti-slop.md](docs/design/anti-slop.md). In short: tokens only, no hard-coded colours or sizes; one colour per meaning; never ask for a PIN on a web page; customer-facing text in French first.

## Code of conduct

By participating you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contributions are licensed under the [Apache 2.0 license](LICENSE).
