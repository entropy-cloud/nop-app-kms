# 07 The Status Surface Belongs In The Delivery Payload

Status: durable · Sources: pdf-pipeline roadmap (M0-WI2, M1-WI4, M3-WI8, M3-WI9, M3-WI10)

## Rule

When a plan's delivery includes a roadmap checkbox tick, the roadmap file is an explicit payload path. Tick before finalizing the digest (the digest normalizes only the selected work item's checkbox), and check `git status` that every status surface the plan changed is either in the payload or deliberately excluded.

## Why

In one roadmap the WI2 and WI4 ticks were left out of the payload path lists and stayed uncommitted. Later a concurrent roadmap swept one of them into an unrelated commit, after which whole-file ownership of that file could never be approved again. The same collision happened repeatedly to the shared dev log, which had to be excluded from payloads while another roadmap had uncommitted entries in it.

## How To Apply

- Build the payload path list from `git status`, not from memory.
- Include the roadmap, log and context files the plan changed - or exclude one explicitly and say why (shared surface with another in-flight roadmap).
- Re-run `commit-plan.mjs --snapshot` after ticking; an unchanged digest proves the tick was normalized correctly.

## Caveat: only `M<n>-WI<n>` ticks are digest-normalized

`tools/commit-plan.mjs` exempts a roadmap tick from the payload digest only when the plan's
`work-item` matches `^M\d+-(WI\d+)$`. Roadmaps whose work items use another milestone prefix
(`C1-WI4`, `C2-WI8`, `C3-WI10`, `C4-WI11`, …) get no exemption: after the mandated post-acceptance
tick the payload changes and the recorded hash must be re-keyed and re-accepted by the auditor
(observed on six work items of the erp-customization-qa roadmap). Re-run `--snapshot` after the
tick, substitute the new hash into the digest-exempt receipt lines only, and request a round-2
audit acceptance; never conclude the tick was normalized without comparing the digest.
