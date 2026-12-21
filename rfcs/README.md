# RFCs

A change that users build on (an HTTP route, an error type, a webhook event, the `Connector` contract, a new platform) starts here, before any code, so that merchants and contributors can weigh in while it is still cheap to change ([ADR 0013](../docs/adr/0013-rfcs-and-governance.md)). Internal choices stay in [docs/adr](../docs/adr/README.md).

## How

1. Open an issue first if the idea is new, to check there is a need.
2. Copy the headings below into `rfcs/NNNN-short-title.md`, with the next free number, and open it as a pull request titled `docs(rfc): ...`. Link the issue.
3. Comments stay open for 7 to 14 days. English and French are both welcome. The author revises the file as comments come in, and lists each revision under History.
4. The maintainers record the decision at the top of the file: **Accepted** or **Declined**, with the reason.
5. Code comes in separate pull requests that link the RFC.

## Headings

Summary · Motivation · Design · Compatibility · Threats · Alternatives · Open questions · Rollout · History

Add sections as needed, such as Emergencies or Later.

| # | RFC | Status |
| --- | --- | --- |
| [0001](0001-scoped-keys-and-spending-limits.md) | Scoped API keys and a spending limit on payouts and refunds | in discussion |
