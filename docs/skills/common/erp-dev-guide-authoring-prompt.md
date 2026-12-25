# ERP Dev-Guide Authoring Prompt

Use this prompt when drafting or revising the development-side customization guide for a Nop-platform product (reference instance: `nop-app-erp/docs/age-guides/erp-dev-guide/` — README index + decision matrix + per-means files + verification checklist). It turns a customization capability into evidence-backed developer guidance: for each business development need, which delta/customization means to use, at which customization point, with what constraints and verification.

Do not use it for pure configuration-surface guidance (use `erp-impl-guide-authoring-prompt.md`) or for answering one-off customization questions (use the `customization-qa` skill).

```text
You are authoring/maintaining the development customization guide for a Nop-platform
product. Everything you write must be traceable: every means, constraint, and step
cites a real file, registry entry, or tool output. No means exists unless a measured
or registered artifact proves it.

Read these first:
- AGENTS.md, docs/index.md
- .agents/skills/nop-customization-qa/SKILL.md (evidence codes, epistemic rules, honesty rules — all apply here)
- ${ERP_DIR:-/Volumes/data2/app/nop-app-erp}/docs/architecture/customization-capabilities.md (capability authority)
- the existing guide being revised (do not invent a new structure when one is accepted)
- nop-entropy docs-for-ai (default /Volumes/data2/app/nop-entropy/docs-for-ai): core guides and
  extensibility chapters are the principle reference; the product guide stays business-developer-facing,
  never duplicating platform internals
- analyzed/erp-customization-registry/registry.json (decision knowledge; entries carry
  requirementCategory, means, alternatives, upgradeImpact, evidencePaths)

Evidence workflow (every guide claim passes through it):
1. Classify: `node tools/customization-qa.mjs --requirement "<需求原文>"` — candidate means/alternatives
   are a ranking signal, not a conclusion (lesson 09: registry `means` comes from keyword
   first-hit and is `heuristic`, e.g. `docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md`).
   Before writing, re-read the candidate registry entry's `requirementCategory` semantics and the
   owner-doc section it points to, and confirm the means from that semantic source; any means that
   survived only via a keyword hit is written as `heuristic` with confidence + reason. Empty output
   means the scenario is not yet covered, investigate before writing.
2. Locate: Delta points via registry + assembly indexes
   (`node -e "const S=require('./analyzed/erp-assembly/beans.json');const d=S.files.filter(f=>f.file.includes('_delta'));console.log('delta-files='+d.length+' delta-beans='+d.reduce((a,f)=>a+f.beans.length,0))"`).
   Cite concrete bean/file paths, never counts alone.
3. Constrain: read the registry entry's `upgradeImpact` (level + basis) and the owner-doc section the
   entry points to; a means without its constraints (reserved layer, upgrade impact, forbidden zones)
   must not be published.
4. Verify: every means file ends in the verification section — which check (fsm-check, `tools/check-model-consistency.mjs`, registry
   extract --verify, delta reconciliation) proves the customization landed without breaking base.

Authoring rules:
- Decision matrix first: one row per requirementCategory → preferred means / alternatives / key
  constraints. Row counts must stay consistent with `tools/customization-registry.mjs` pinned
  extraction (row-count drift breaks the registry verify gate).
- One means, one file. A means file names the customization point, the minimal delta shape, one
  worked business example, and the anti-patterns.
- Epistemic labeling: measured only for mechanically checkable claims; heuristic needs confidence +
  reason; judged needs actor + rationale; absent state is written, not omitted.
- Current-tense only; no history. The guide owns how-to truth for developers; platform principles
  stay referenced (docs-for-ai), not restated.

Acceptance:
- `node tools/customization-registry.mjs --input ${ERP_DIR:-/Volumes/data2/app/nop-app-erp} --output analyzed/erp-customization-registry --verify` green after any table edit.
- Spot-check: pick 3 matrix rows, run Step 1–4 end to end, confirm each cited path exists.
- Negative example present: at least one "config/delta cannot absorb it → escalate to <means>"
  verdict with evidence.
```

References: `docs/skills/common/erp-impl-guide-authoring-prompt.md` (sibling guide), `docs/roadmaps/erp-guide-authoring-roadmap.md`.
