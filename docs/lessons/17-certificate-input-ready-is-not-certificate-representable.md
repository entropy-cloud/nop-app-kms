# Lesson 17: certificate-input-ready ≠ certificate-representable

## The pattern

A payload that passes an **emit-side** validator is not automatically a shape the downstream **kernel verifier** can represent. When the minting surface produces a payload whose epistemic form (e.g. "gate passed but the zero-hit field is conservatively unknown because a channel is unprovable") is not a legal form in the consuming contract, the authoritative verifier names and rejects it — honest, but the delivery gate stays blocked.

Concrete instance (M7-WI22 → WI7 kernel): `tools/field-coverage-certs.mjs` correctly emitted a gate-passed conservative-unknown progress certificate (`coverage/verdict = unknown/unknown`, credit-veto reason recorded in provenance), because the credited fact (`mybatis-mapper-xml` channel `unprovable(input-face-empty)`) lived only in the emit-side `unprovableLedger` — the certificate **input contract had no field carrying per-channel unprovability**. The kernel (`verifyCertificate`) had exactly one legal gate-passed form (`not-covered`/`refuted`), so `cert-verify` honestly failed exit=1, and downstream consumption was blocked.

## Durable rules

1. **Certificate-input-ready ≠ certificate-representable.** Passing emit-side validation does not mean the kernel verify can express the payload's epistemic form. Before minting against a contract, prove the kernel's representable forms cover the shapes you intend to emit.
2. **Epistemic facts must enter the certificate input contract, not only an emit-side ledger.** If a fact changes the legal verdict space (here: per-channel unprovability), it needs a closed, kernel-consumable field (`unprovableChannels` on the input entry, mirrored to `negationGate`), otherwise it is unrecoverable at verify time.
3. **Contract-surface changes are proven with bidirectional kernel tests first**: positive (new form verifies clean), negative (legacy form keeps its exact verdict and its exact named problem string), illegal-value, and legacy-still-verifies — before the emit face writes the new key and the whole chain re-runs.
4. **Cross-surface handoff discipline**: when surface A mints into kernel B's contract and closure records a representability gap, the successor item that widens kernel B must also carry the owner-doc increment, the lesson, the emit-face wiring, and the full-chain rerun (new runId registered in both plans) — the gap is an interface property, not a one-file bug.

## Promote

- Reusable prompt candidate: when planning a mint→verify chain, add a checklist item "enumerate the kernel's legal verdict forms; prove each planned emitted shape is one of them".
- Check-script candidate: a gate that dry-runs `verify` over the minted bundle before delivery (already practiced: `cert-run` runs `verifyBundle` and records problems verbatim).
