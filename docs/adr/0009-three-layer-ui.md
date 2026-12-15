# 0009. Three layer UI on every platform

**Context.** Passerelle ships interfaces on four platforms: Web Components, Android (Compose), iOS (SwiftUI) and Flutter. Hundreds of contributors will touch them. Without one structure, each platform invents its own, reviews become opinion, and design system internals leak into merchants' code. The Three Layer UI Architecture ([ElectronDS](https://github.com/gabriel-TheCode/ElectronDS/blob/main/docs/ARCHITECTURE.md)) already gives that structure on Compose and SwiftUI. The web has no convention by that name, but each of its rules is established practice there under other names: headless plus styled layers, container and presentational components, tiered tokens.

**Decision.** Every platform's design system follows the three layers:

1. **Primitive** (internal): renders fully resolved values, has no meaning.
2. **Variant** (internal): receives one subclass of the component's UI model and resolves semantic tokens into raw values.
3. **Component** (public): the single entry point, driven by a sealed UI model, emitting one signal per interaction.

The design system holds no copy and no behaviour; screens own data, meaning and events through Route, Screen and pure mappers.

On the web, for `pas-*`:

| Layer | Web form |
| --- | --- |
| Tokens | `--pas-*` custom properties and the generated TypeScript module; semantic tokens only are public |
| Primitive | Lit template functions in `components/<name>/primitives/`. **Never a custom element**: everything passed to `customElements.define` is global and public, and staying in one shadow root keeps ARIA references working ([0003](0003-web-components.md)) |
| Variant | Functions in `components/<name>/variants/` plus `<name>.styles.ts`, where `:host([tone=success])` maps to semantic tokens |
| Component | The `<pas-x>` element, the only export |
| UI model | A TypeScript discriminated union passed as the `model` property. Simple descriptive components also keep HTML attributes, so they work without JavaScript |
| Signal | A `CustomEvent` named `pas-<action>` (`pas-resend`, `pas-dismiss`), `bubbles` and `composed`, with a typed `detail`. Never a function in a model |
| Route / Screen | A feature element that loads state (`pas-checkout`) renders a stateless view from a UI state produced by a pure, tested mapper |

The web has no `internal` keyword, so visibility is enforced by: the `exports` map of `package.json` (component entries only); Biome `noRestrictedImports` forbidding another component's `primitives` or `variants`; the generated Custom Elements Manifest as the record of the public API ([0012](0012-versioning-and-stability.md)); an audit in CI.

**Consequences.** New components follow the layout immediately; the 14 existing ones migrate one by one, behind screenshot tests, so nothing changes visually. `pas-status` loses its built-in labels, which move to the feature layer ([0010](0010-ui-and-elements.md)). Mobile SDKs apply the same rules with their platform idioms; the shared parts (tokens, copy, operators, checkout states) come from [0011](0011-shared-contracts.md).

**Status.** Accepted.
