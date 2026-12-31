# 0018. Reconciliation application as its own package

**Context.** The first version of the reconciliation proposal put the domain, the matcher,
the statement format adapters, the engine, the scheduler and report sealing in `core`. Core
is imported by every connector, server and SDK, and is the stable hexagonal contract; the
reconciliation feature is optional, its formats follow each country's operator exports and
its policy will keep evolving during evaluation. At the same time the reconciliation store
port and its records cannot simply follow the engine out of core: the memory and SQLite
adapters in core, and the PostgreSQL adapter, implement `ReconciliationStore` and need its
atomic `commitCase` with the transaction tables. Moving the records or the port would create
a cycle between core and the feature.

**Decision.** Split by responsibility, not by file name:

- `@nativia/passerelle-core` keeps the **contracts**: the reconciliation records and helpers
  in `core/src/domain/reconciliation.ts` and the `ReconciliationStore` port (which extends
  `Store`). The stores keep implementing them without a new dependency.
- The new package `@nativia/passerelle-reconciliation` owns the **policy and orchestration**:
  `ReconciliationEngine`, `ReconciliationScheduler`, the pure matcher, the statement format
  adapters, canonical JSON and sealed reports. It depends on core; core never imports it.
- The server accepts a `ReconciliationEngine` through its options and imports the engine only
  as a type. The CLI depends on the reconciliation package to instantiate the engine and
  scheduler. Deployments that do not reconcile can omit the package.
- The package graph is `reconciliation → core`, `server → core (+ reconciliation types)`,
  `passerelle → server + reconciliation`; the PostgreSQL package still depends only on core.

**Consequences.** The core bundle and the generated declarations no longer carry matching
or statement parsing logic. Consumers that used the reconciliation exports from core import
them from `@nativia/passerelle-reconciliation`; the domain types and `ReconciliationStore`
remain exported from core. Both packages are versioned together with Passerelle. A future
step could move operator-specific formats to connector-owned adapters, or extract the
transaction engine as well, but neither is needed to remove the current coupling. This
decision is part of the same proposal: it still requires the prior evaluation of ADR 0017.

**Status.** Proposed — pending evaluation. Implemented on `feat/reconciliation-engine`.
