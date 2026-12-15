# 0012. Versioning and API stability

**Context.** Merchants will build on the HTTP API, webhooks, SDKs and Web Components. A silent break in any of them costs a merchant money. Contributors need to know what they may change freely.

**Decision.**
- **The public API is listed**: HTTP routes under `/v1`, webhook event schemas, the public API of each SDK, `custom-elements.json` (attributes, properties, events, `::part`, CSS custom properties), semantic token names, and the `Connector` interface. Everything else is internal and may change at any time.
- **SemVer per package.** npm packages are versioned with Changesets; each pull request that changes a published package adds a changeset. SDKs have their own versions and a compatibility table with the API.
- **HTTP API**: additions only within `/v1`. A breaking change opens `/v2`, and both live side by side for at least 12 months.
- **Deprecation**: announced in the changelog, warned at runtime, removed only at the next major.
- **Checks in CI** block an unannounced break: oasdiff on the OpenAPI spec, a diff of `custom-elements.json`, binary-compatibility-validator for Kotlin, `swift package diagnose-api-breaking-changes` for Swift, an API diff for Dart.

**Consequences.** Slightly more work per pull request (a changeset, sometimes an API file update). Before 1.0, minors may break with a changeset that says so; the checks run in report mode until then.

**Status.** Accepted.
