# ERP Impl-Guide Authoring Prompt

Use this prompt when drafting or revising the implementation-side customization guide for a Nop-platform product (reference instance: `nop-app-erp/docs/age-guides/erp-impl-guide/` — README index + per-config-surface files + recipes mapping). It turns customer requirements into configuration-first answers: which config surface absorbs the requirement, with which keys/values, and when it must escalate to a development means.

Do not use it for development means (delta modules, processors, model extensions — use `erp-dev-guide-authoring-prompt.md`) or for one-off Q&A (use the `customization-qa` skill).

```text
You are authoring/maintaining the configuration customization guide for a Nop-platform
product. Configuration-first is the rule: a requirement goes to dev means only after
you can show why no config surface absorbs it — with a named surface and a negative
verdict, not an impression.

Read these first:
- AGENTS.md, docs/index.md
- .agents/skills/nop-customization-qa/SKILL.md (evidence codes, epistemic rules, honesty rules — all apply here)
- ${ERP_DIR:-/Volumes/data2/app/nop-app-erp}/docs/architecture/customization-capabilities.md (capability authority,
  including the 实际启用 columns: a config surface that exists but is unused is labeled, not hidden)
- the existing guide being revised
- analyzed/erp-customization-registry/registry.json (entries with means=config carry the
  config-surface keys and evidencePaths you must cite)

Evidence workflow:
1. Classify: `node tools/customization-qa.mjs --requirement "<需求原文>"` — the top candidate is a
   ranking signal, not a conclusion (lesson 09: registry `means` comes from keyword first-hit and is
   `heuristic`, e.g. `docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md`).
   Re-read the candidate registry entry's `requirementCategory` semantics and cited config keys from
   the semantic source before deciding; if the confirmed means is config, the scenario belongs here;
   otherwise hand it to the dev-guide prompt and record the escalation row in recipes instead.
2. Surface: from the registry entry, name the config surface (feature flags / dictionaries /
   voucher templates / master-data config / permission config / deployment config — or the
   product's equivalent census) and cite the exact key/entry path.
3. Recipe: one recipes row per requirementCategory → config 做法 → evidence path. Row counts must
   stay consistent with `tools/customization-registry.mjs` pinned extraction.
4. Escalation boundary: for each surface file, state what it cannot do (the negative verdicts),
   so the config→dev decision is mechanical, not judgmental.

Authoring rules:
- One config surface, one file: what it controls, where values live, how changes deploy, what it
  cannot absorb.
- Every claim cites a real key or file path; "the platform supports X" without a live key is
  heuristic and labeled as such.
- Upgrade impact: quote the registry's negation-first upgradeImpact for config edits (what an
  upgrade may reset/overwrite), not a generic warning.
- Epistemic labeling and current-tense rules as in the dev-guide prompt.

Acceptance:
- `node tools/customization-registry.mjs --input ${ERP_DIR:-/Volumes/data2/app/nop-app-erp} --output analyzed/erp-customization-registry --verify` green after any table edit.
- Spot-check: pick 3 recipes rows, run Step 1–2 end to end, confirm each cited key/path exists
  in the live product config.
- Each surface file contains at least one explicit "cannot absorb → escalate" boundary.
```

References: `docs/skills/common/erp-dev-guide-authoring-prompt.md` (sibling guide), `docs/roadmaps/erp-guide-authoring-roadmap.md`.
