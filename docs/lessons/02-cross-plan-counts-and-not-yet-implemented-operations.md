# Cross-Plan Counts And Not-Yet-Implemented Operations

## Lesson

A roadmap jointly delivered by multiple plans needs one explicit running counter for derived
bookkeeping values (for example, "planned operations remaining"). Each plan must state the counter
value after its own delivery and verify it against sibling plans, and must scope code only to
operations that actually exist in the implementation.

## Evidence

Independent draft reviewers rejected four plans in the KMS improvement roadmap for stale
planned-operation counts, and one for naming operations that had no `serveRpc` branch at all.
The correct sequence was seven → six → five → three → two → one → zero as each delivering plan
landed. A conformance suite over "all registered operations" was unattainable because the owner
doc registered 17 operations while only 12 had implementations; the fix was a fixture field
`status: implemented|planned` and a gate over the implemented set only.

## Practice

- Put the running count and its derivation in each plan's goal and verification text.
- Derive operation coverage from source branches, not from a prose registry, and report planned
  operations as pending rather than failing.
- A reviewer's off-by-one finding is a structural defect, not a cosmetic note: fix it before
  execution, because owner docs are updated from that count.
