# 0010. Two web packages: ui and elements

**Context.** `pas-checkout` mixes two jobs: it is a visual component, and it is a feature with a countdown, per operator copy in French and English, and a "send again" action. `packages/ui/src/internal/i18n.ts` holds customer copy inside the design system. Under [0009](0009-three-layer-ui.md) a design system holds no copy and no behaviour. Merchants still need a drop-in tag that works in any page, WordPress included.

**Decision.**
- `@nativia/passerelle-ui` is the design system: three layers, content agnostic, behaviourally neutral. Every visible string comes from the model or a slot.
- `@nativia/passerelle-elements` holds the drop-in features for merchants: `pas-checkout` first, later payout or refund forms. An element owns its copy (language files generated from [0011](0011-shared-contracts.md)), its state machine and its calls to the public API, and renders only public components of `ui`.
- The site and the dashboard are applications: they consume public APIs only.

**Consequences.** One more package to publish. `pas-checkout` keeps its tag name and moves to `elements`; `ui` keeps re-exporting it for one minor version with a deprecation warning. The same split exists on mobile: the SDK's design system versus its payment sheet feature.

**Status.** Accepted.
