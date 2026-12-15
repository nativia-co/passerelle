# 0013. RFCs, governance and connector maturity

**Context.** ADRs record internal decisions. Changes that affect users (a new endpoint, a change to the `Connector` contract, a break, a new platform) need a place where users and contributors can weigh in before code is written. Connectors depend on people who have access to an operator's sandbox, often in one country.

**Decision.**
- **RFCs** for anything in the public API ([0012](0012-versioning-and-stability.md)) or a new platform: a file in `rfcs/`, opened as a pull request, with a comment period of 7 to 14 days. ADRs stay for internal, hard to reverse choices. General ideas start in GitHub Discussions.
- **`GOVERNANCE.md`** describes the roles (contributor, connector maintainer, core maintainer), how one becomes a maintainer, and who decides when there is no consensus. While Nativia is the only core maintainer, it says so.
- **Contributions** are signed off with the DCO (`Signed-off-by`), not a CLA. The licence stays Apache 2.0 for its patent grant.
- **Connector maturity**: *experimental* → *beta* (tested on the operator's official sandbox, a named maintainer) → *stable* (real transactions verified, the connector contract suite passes). Each connector has its own `CODEOWNERS` entry, ideally someone in the country concerned.
- **Security**: private vulnerability reporting on GitHub, CodeQL, Dependabot, OpenSSF Scorecard, npm provenance, an SBOM with each release, and a written threat model (API keys, webhook signature and replay, personal data, customer pages without secrets).

**Consequences.** Slower start for large changes, clearer review for everyone. All tools listed are free for public repositories.

**Status.** Accepted.
