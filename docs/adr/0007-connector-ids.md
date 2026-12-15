# 0007. Connector ids by operator and country

**Context.** Today a connector is identified by its operator (`mtn_momo`). MTN MoMo in Cameroon and in Ghana have different credentials, currencies and sometimes behaviours, and a merchant may use both.

**Decision.** Identify connectors as `operator:country` (`mtn_momo:CM`, `mtn_momo:GH`) in a registry that maps a phone number to a connector. Keep `operator` on transactions for compatibility, add `country`.

**Consequences.** Every connector declares its country in its manifest ([0011](0011-shared-contracts.md)); credentials are configured per `operator:country` and per account ([0015](0015-account-everywhere.md)). Existing ids without a country keep working and resolve to the only configured country for that operator.

**Status.** Accepted (was proposed).
