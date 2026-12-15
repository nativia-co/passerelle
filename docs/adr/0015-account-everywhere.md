# 0015. An account id on every record

**Context.** Passerelle runs for one merchant today. Platforms, agencies and marketplaces will want one installation for several merchants. Adding tenancy later means migrating every table, every key and every query, under production data.

**Decision.** Every transaction, idempotency key, API key, connector credential, webhook endpoint and event carries an `account_id`. A single merchant installation uses `acct_default`. Idempotency keys are unique per account. Every store query is scoped by account; the `Store` contract suite checks that one account never sees another's data.

**Consequences.** One more field everywhere and a migration of the SQLite schema now, while data is small. No multi-account features yet (no account API, no dashboard switcher): only the shape of the data.

**Status.** Accepted. Implemented.
