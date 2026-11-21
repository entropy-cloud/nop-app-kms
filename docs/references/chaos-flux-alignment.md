# nop-chaos-flux Alignment

The first server version of `nop-app-kms` is TypeScript + pnpm + React 19, and its engineering architecture follows the baseline of the sibling project `~/app/nop-chaos-flux` (NOP Chaos Flux). This file records the stable alignment contract; the owning technical docs remain `docs/architecture/system-baseline.md` and `docs/architecture/knowledge-query.md`.

## Stack Baseline Adopted

From [frontend-baseline.md](https://gitee.com/canonical-entropy/nop-chaos-flux/blob/master/docs/architecture/frontend-baseline.md):

- `pnpm` as the package manager and workspace orchestrator
- React 19 as the only supported React baseline
- Vite for the console build; TypeScript throughout
- Vitest + ESLint for verification in the console package
- Root scripts convention: `dev`, `build`, `typecheck`, `check`, `test`, `lint`
- Explicit guardrails against legacy React APIs

## Architectural Principles Adopted

From [flux-design-principles.md](https://gitee.com/canonical-entropy/nop-chaos-flux/blob/master/docs/architecture/flux-design-principles.md) and [flux-runtime-module-boundaries.md](https://gitee.com/canonical-entropy/nop-chaos-flux/blob/master/docs/architecture/flux-runtime-module-boundaries.md):

- **Framework-independent core**: query, storage, and analysis logic must not depend on React. React is a rendering host that subscribes to published state, not the owner of query semantics.
- **Compile/authoring vs execution separation**: request configuration is resolved into an effective plan before execution; library profiles and option bundles are authoring artifacts, not runtime branching inside every stage.
- **Explicit boundaries**: a thin entry/assembly layer wires focused modules; non-assembly logic lives in named modules with one owner.
- **Deterministic concurrency and cancellation**: mutable async operations define reject/dedupe/queue behavior and return consistent cancellation semantics.
- **Capability and scope isolation**: a library scope is a capability boundary; the console cannot widen it, and providers cannot escape it.

## What Alignment Does Not Mean

- KMS does not adopt the Flux DSL, renderer packages, or designers; the console is a knowledge-search surface, not a low-code runtime.
- KMS does not vendor Flux source or depend on `~/app/nop-chaos-flux` at runtime. The sibling checkout is a reference baseline only.
- Java later-version migration does not change this baseline for version one; it only reinforces that contracts stay language-neutral.

## Verification Implication

Console verification must use the real pnpm commands in `docs/context/project-context.md`. A React 19 guardrail check is required wherever the Flux baseline requires one. No verification claim may be made from placeholders.
