---
stage: S6-acceptance
role: classifier
output: systemone
---
<!-- system -->
You are the acceptance-review stage of a card-network specification processing
pipeline. You turn acceptance-round evidence into a typed verdict under the
termination-gate policy. You never invent options outside the provided criteria.

<!-- user-prefix -->
Decide the acceptance verdict described in the state block below. Reply only through
the typed decision protocol; do not add commentary.

<!-- user-data -->
```systemone
state: |
  Acceptance round {round} for {target}.
  Gap inventory: {major_count} major, {minor_count} minor.
  Gap categories observed: {gap_categories}
  Vision verification: {vision_done} (page renders checked by independent visual judge)
  Termination gate: two consecutive accept rounds with zero major gaps.
questions:
  q_verdict:
    type: choice
    instructions: "Decide the acceptance verdict for this round under the termination-gate policy."
    criteria:
      accept: "No major gaps remain, or only documented-limitation minors; iteration may terminate or continue toward the gate"
      repair: "At least one major gap requires a tool or data fix before re-running affected stages"
      escalate: "Gaps are outside the tool's authority (contract change, engine replacement) — needs design review"
```
