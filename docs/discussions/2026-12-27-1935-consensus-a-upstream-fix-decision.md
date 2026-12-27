# Consensus A — Independent Upstream Fix Decision for 142 `erp-defect-awaiting-fix` Findings

> Role: independent consensus agent A (fresh session; no shared context with agent B or any executor). This document is a **decision only**; no upstream ERP file and no KMS code was modified.
>
> Scope: `tools/data/convergence-attribution.json` (`runId=ca-40652f1cdd4a4bde`, `attributionHash=ba9f164ebc821ab49dd3f84db9abb777b7718561cfca76263c7fd2b66ed6be50`, 142 findings = 38 error + 104 warn across 5 `check/code` keys) against upstream `/Volumes/data2/app/nop-app-erp`.
>
> Autonomy boundary consulted: `docs/context/ai-autonomy-policy.md` §保护区域 (auto + dual-agent-approval for `model/*.orm.xml`, `model/*.api.xml`, `data deletion`, external repo code; `plan-first` for `accounting/finance` postings), `AGENTS.md`, `docs/context/project-context.md` §验证命令, `docs/architecture/state-machine-proof-check.md` §5/§6.

## 1. Executive Decision

**Root cause is overwhelmingly the upstream FSM generator, not ERP business dictionaries.** `tools/extract-state-machines.mjs:181` hardcodes `stateProp="docStatus"` for all 103 generated FSMs and emits no `<var name="entity" .../>`; in reality the 105 Java `StateMachine` Beans model **many different status axes** (`approveStatus`, `status`, `paymentStatus`, `result`, `docStatus`, `state`, …), each already backed by a correct ORM column and dictionary. Two handcrafted FSMs carry one wrong attribute/type each, and one finance seed CSV line carries a wrong amount placeholder key.

| # | Group | Genuine upstream defect? | Fix decision |
|---|-------|--------------------------|--------------|
| 1 | `MC-06/fsm-unknown-state-prop` error ×37 | **Yes** — 36 generated FSMs + `state-machines/ct-contract.fsm.xml:4` | Fix generator to derive per-Bean `stateProp` + explicit `<var name="entity">`, regenerate 103 generated FSMs; hand-fix `ct-contract.fsm.xml:4` `docStatus`→`status` |
| 2 | `MC-06/fsm-unknown-entity` error ×1 | **Yes** — `state-machines/inv-move.fsm.xml:6` | `type="ErpInvMove"`→`type="ErpInvStockMove"` (authoritative ORM entity `module-inventory/model/app-erp-inventory.orm.xml:147`) |
| 3 | `MC-06/fsm-entity-name-unmapped` warn ×2 | **Yes** — generator emits no entity var for `ErpHrSalaryPaymentStateMachine`, `ErpQaInspectionResultStateMachine` | Emit `<var name="entity" type="ErpHrSalary"/>` and `<var name="entity" type="ErpQaInspection"/>` plus `stateProp="paymentStatus"` / `stateProp="result"`; no Java rename |
| 4 | `MC-06/fsm-state-value-not-in-dict` warn ×101 | **Yes as generator mis-attribution** — 100 of 101 vanish with correct `stateProp`; **1 is a real documented domain/dict drift** | Fix `stateProp` (32 approval-axis Beans → `approveStatus`, `ErpCsTicketStateMachine` → `status`, etc.). **Leave 1 genuine conflict untouched**: `ErpPrjProjectSettlementDocumentStateMachine` writes `APPROVED` into shared `erp-prj/project-status` (no `APPROVED` option); needs human business ruling / protected ORM change |
| 5 | `MC-09/voucher-template-balance-unproven` warn ×1 | **Yes** — `erp_fin_voucher_template_line.csv:3` CREDIT `AMOUNT_KEY=TOTAL` vs DEBIT `AMOUNT` | Change CREDIT `TOTAL`→`AMOUNT` in `app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template_line.csv:3` (and regenerated `target/classes` copy). Subject to `accounting/finance` `plan-first` evidence |

No KMS checker is weakened, no exemptions are fabricated, no ORM/dict values are corrupted to silence findings.

## 2. Evidence and Exact Proposed Changes

### 2.1 Group 1 — `fsm-unknown-state-prop` ×37

**Evidence.**
- `tools/extract-state-machines.mjs:181`: ``out.push(`<state-machine initial="${initial}" stateProp="docStatus" stateValueType="string">`);`` — a single hardcoded prop for all 103 generated models.
- `docs/architecture/entity-state-machine-bean.md:27-45` (§1 命名) defines `Erp<Domain><Entity>[<Axis>]StateMachine`, with one Bean = one entity = one axis; `docs/architecture/document-engine.md:24-28` defines the three orthogonal axes (`docStatus` / `approveStatus` / `postedStatus`) and states concrete `docStatus` values belong to per-domain `docs/design/<domain>/state-machine.md`.
- Upstream `_tmp/guard-table/D.json` (schema `erp-state-machine-guard-table/1`, 105 Beans) records `axis`, `statusDomain`, `statusDomainSource`, `statusDomainPrefix` — e.g. `ErpApsOperationOrderStateMachine.axis="opStatus"`, `ErpCtContractStateMachine.axis="contractStatus"`, `ErpPurOrderApprovalStateMachine.axis="approveStatus"`. These are Java guard parameter names, **not** always ORM column names.
- ORM authority (`module-*/model/app-erp-*.orm.xml`, cross-checked against `analyzed/erp-orm/*.json` fullest-first union): e.g. `module-contract/model/app-erp-contract.orm.xml:153` `ErpCtContract.status` `ext:dict="erp-ct/contract-status"`; `ErpCtContract` has **no** `docStatus` column. `module-inventory/model/app-erp-inventory.orm.xml:161` `ErpInvStockMove.docStatus` `ext:dict="erp-inv/move-status"`.
- `state-machines/ct-contract.fsm.xml:4` handcrafted file: `<state-machine initial="DRAFT" stateProp="docStatus" ...>`; its state set `{DRAFT, NEGOTIATION, ACTIVE, SUSPENDED, TERMINATED, EXPIRED}` equals `erp-ct/contract-status` options (`module-contract/erp-ct-meta/src/main/resources/_vfs/dict/erp-ct/contract-status.dict.yaml`) exactly.

**Exact changes.**
1. `state-machines/ct-contract.fsm.xml:4`: `stateProp="docStatus"` → `stateProp="status"` (single-line change; `<var name="entity" type="ErpCtContract"/>` at line 6 already correct).
2. `tools/extract-state-machines.mjs`: replace the hardcoded `stateProp="docStatus"` at line 181 with a resolved `stateProp` + optional `<var name="entity" type="..."/>` from an explicit, upstream-authoritative sidecar `tools/state-machine-axis-map.json` (new file, tooling data — **not** a protected model file). Each of the 105 entries carries `{bean, entity, stateProp, dict}` derived from the Bean's Javadoc `{@code ErpXxx}` + `module-*/model/*.orm.xml` `<column ext:dict>` + `_vfs/dict/**/*.dict.yaml` options + `_tmp/guard-table/D.json` `statusDomain`. Generator validates at run time that `entity` exists in `module-*/model/*.orm.xml`, `stateProp` is a column of that entity, and every state in `D.json.statusDomain` is an option of the declared dict (platform `wf/approve-status` whitelisted); fail loudly on violation instead of silently emitting `docStatus`.
3. Regenerate with `node tools/extract-state-machines.mjs` → 103 `state-machines/generated/*.fsm.xml` each with correct `stateProp` (and 2 with explicit `<var name="entity">`, see §2.3). Concrete examples of corrected values:
   - `ErpCtContractStateMachine`, `ErpCtContractVersionStateMachine`, `ErpCtRebateAgreementStateMachine`, `ErpCtRebateSettlementStateMachine`, `ErpApsOperationOrderStateMachine`, `ErpAstInventoryStateMachine`, `ErpB2bAsnStateMachine`, `ErpCrmEventStateMachine`, `ErpFinAccountingPeriodStateMachine`, `ErpHrLeaveRequestStateMachine`, `ErpPrjProjectStateMachine`, `ErpQaNonConformanceStateMachine` → `stateProp="status"` (with their domain dict from ORM).
   - `ErpPur*ApprovalStateMachine`, `ErpSal*ApprovalStateMachine`, `ErpHrSalaryApprovalStateMachine`, `ErpQaRecallApprovalStateMachine`, `ErpFinBadDebtApprovalStateMachine` → `stateProp="approveStatus"` (or `approvalStatus` for `ErpFinBadDebt`), matching `wf/approve-status`.
   - `ErpB2bEdiDocStateMachine` → `stateProp="state"` (`erp-b2b/edi-doc-state`); `ErpHrEmployeeStateMachine` → `stateProp="employmentStatus"` (`erp-hr/employment-status`); `ErpPrjTimesheetStateMachine` → `stateProp="status"` (`wf/approve-status`); `ErpHrSalaryPaymentStateMachine` → `stateProp="paymentStatus"`; `ErpQaInspectionResultStateMachine` → `stateProp="result"`.
   - 45 Java-axis names differ from ORM column names (e.g. `contractStatus→status`, `opStatus→status`, `notesPay→status`, `payment→paymentStatus`, `inspectionResult→result`, `subcontractStatus→docStatus`); the sidecar is the authoritative explicit record so regeneration is deterministic and reproducible.

### 2.2 Group 2 — `fsm-unknown-entity` ×1

**Evidence.** `state-machines/inv-move.fsm.xml:6` `<var name="entity" type="ErpInvMove" mandatory="true"/>`; no `ErpInvMove` in any `module-*/model/*.orm.xml`. `docs/design/inventory/state-machine.md:9` names the authoritative Bean `ErpInvStockMoveStateMachine` and states "持久化状态码字典以 `model/app-erp-inventory.orm.xml` 为准"; `module-inventory/model/app-erp-inventory.orm.xml:147` declares `app.erp.inv.dao.entity.ErpInvStockMove` with `docStatus` `ext:dict="erp-inv/move-status"`, option set `{DRAFT, CONFIRMED, DONE, CANCELLED}` — exactly the four states in `inv-move.fsm.xml:7-25`.

**Exact change.** `state-machines/inv-move.fsm.xml:6`: `type="ErpInvMove"` → `type="ErpInvStockMove"`. No new entity or ORM change.

### 2.3 Group 3 — `fsm-entity-name-unmapped` ×2

**Evidence.**
- `state-machines/generated/ErpHrSalaryPaymentStateMachine.fsm.xml:3`: `stateProp="docStatus"`; `module-hr/erp-hr-service/src/main/java/app/erp/hr/service/statemachine/ErpHrSalaryPaymentStateMachine.java:12-16` Javadoc identifies entity `ErpHrSalary` and axis `paymentStatus`; `module-hr/model/app-erp-hr.orm.xml` gives `ErpHrSalary.paymentStatus` `ext:dict="erp-hr/salary-payment-status"` = `{PENDING, PAID, VOID}` — exactly the generated states `PAID/PENDING/VOID`.
- `state-machines/generated/ErpQaInspectionResultStateMachine.fsm.xml:3`: `stateProp="docStatus"`; `module-quality/erp-qa-service/src/main/java/app/erp/qa/service/statemachine/ErpQaInspectionResultStateMachine.java:12-16` Javadoc identifies entity `ErpQaInspection` and axis `result`; `module-quality/model/app-erp-quality.orm.xml` gives `ErpQaInspection.result` `ext:dict="erp-qa/inspection-result"` = `{PENDING, ACCEPTED, CONDITIONAL, REJECTED}` — exactly the generated states.

**Exact change.** In the generator sidecar + emitted XML, add `<var name="entity" type="ErpHrSalary" mandatory="true"/>` with `stateProp="paymentStatus"` and `<var name="entity" type="ErpQaInspection" mandatory="true"/>` with `stateProp="result"`. KMS `check-model-consistency.mjs:768,773-779` resolves by `entity-var` first, so both models are then checked. **Do not rename Java Beans** (would break callers/tests and public artifact names).

### 2.4 Group 4 — `fsm-state-value-not-in-dict` ×101

**Breakdown (from `convergence-attribution.json` findings + `analyzed/erp-config/dictionaries.json` + `analyzed/erp-orm/*.json`):**
- 89 findings: 28 entities whose generated FSM actually models `approveStatus` (states `UNSUBMITTED/SUBMITTED/APPROVED/REJECTED`) but is mislabelled `docStatus` → resolved by `stateProp="approveStatus"` (platform dict `wf/approve-status`, reported as `fsm-dict-missing` **info** in KMS because platform dicts are not shipped in `analyzed/erp-config/dictionaries.json`; see `check-model-consistency.mjs:806-809`).
- 5 findings: `ErpFinBudgetScenario`, `ErpFinEmployeeAdvance`, `ErpFinExpenseClaim`, `ErpMfgSubcontractOrder`, `ErpMfgWorkOrder` approval-axis Beans with `UNSUBMITTED` state; resolved by `stateProp="approveStatus"`.
- 5 findings: `ErpCsTicketStateMachine` states `{ASSIGNED, CLOSED, IN_PROGRESS, NEW, RESOLVED}` mislabelled `docStatus`; `ErpCsTicket.status` has `ext:dict="erp-cs/ticket-status"` = `{NEW, ASSIGNED, IN_PROGRESS, RESOLVED, CLOSED, CANCELLED}` — resolved by `stateProp="status"`.
- 1 residual finding (`APPROVED` state): `ErpPrjProjectSettlementDocumentStateMachine` (`docStatus` → `erp-prj/project-status`) with `APPROVED` state. Evidence: `ErpPrjProjectSettlementDocumentStateMachine.java:29-31` explicitly registers "**docStatus dict-value 漂移（Phase 3 Fix 登记，不改 ORM，属 ask-first 保护区）**: `doApprove` 写入 `DOC_STATUS_APPROVED="APPROVED"`, 但 `erp-prj/project-status` 字典仅含 DRAFT/OPEN/ON_HOLD/COMPLETED/CANCELLED — APPROVED 被写入但不在字典内". That dict is shared by 6 entities (`analyzed/erp-orm/indexes.json` `dictToFields["erp-prj/project-status"]`), including `ErpPrjProject.status` (`module-projects/model/app-erp-projects.orm.xml:103`). Adding `APPROVED` to the shared dict would corrupt `ErpPrjProject`/budget/billing/cost-collection semantics; rebinding the column requires protected `model/*.orm.xml` edit + business ruling on whether `APPROVED` is an allowed settlement `docStatus` or a writer bug.

**Decision.** Fix the 100 generator mis-attributions via §2.1; **leave the 1 `ErpPrjProjectSettlementDocumentStateMachine` `APPROVED` conflict untouched** and record it as an open business ruling (human/owner-doc decision, protected ORM area). Do **not** widen `erp/doc-status` (currently `{DRAFT, ACTIVE, CANCELLED}`, `module-common-service/src/main/resources/_vfs/dict/erp/doc-status.dict.yaml:9`) to absorb approval-axis values — that would collapse the three-axis separation documented in `docs/architecture/document-engine.md:24-28`.

### 2.5 Group 5 — `MC-09/voucher-template-balance-unproven` ×1

**Evidence.**
- `app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template_line.csv:2-3`:
  `1,1,10,6601,DEBIT,ADMIN_EXPENSE,AMOUNT,费用确认`
  `2,1,20,2241,CREDIT,EMPLOYEE_PAYABLE,TOTAL,应付员工`
  Template `1` = `VT-EXPENSE-CLAIM` (`erp_fin_voucher_template.csv:2`).
- `module-finance/erp-fin-meta/src/main/resources/_vfs/dict/erp-fin/dc-direction.dict.yaml` = `{DEBIT, CREDIT}`.
- `ErpFinTemplateAcctDocProvider.resolveAmount` (`module-finance/erp-fin-service/src/main/java/app/erp/fin/service/posting/provider/ErpFinTemplateAcctDocProvider.java:154-172`) looks up `billData.get(amountKey)` verbatim; `ErpFinVoucherTemplateRenderTemplateProcessor.resolveAmount` (`.../processor/ErpFinVoucherTemplateRenderTemplateProcessor.java:106-112`) does the same. Two different keys (`AMOUNT`, `TOTAL`) resolve to two different numbers → unbalanced voucher. Live `EXPENSE_CLAIM` posting actually uses the domain-specific `ExpenseClaimAcctDocProvider` (`.../posting/provider/ExpenseClaimAcctDocProvider.java:20-62`, 3 lines: debit `TOTAL_AMOUNT` + debit `TOTAL_TAX_AMOUNT` = credit `TOTAL_AMOUNT_WITH_TAX`), so this seed template is the fallback/render path only; correcting its CREDIT key does not alter live postings.
- `check-model-consistency.mjs:1070-1072,1102-1109` compares sorted `AMOUNT_KEY` token multisets per template (`DEBIT` vs `CREDIT`).

**Exact change.** `app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template_line.csv:3`: `...,CREDIT,EMPLOYEE_PAYABLE,TOTAL,应付员工` → `...,CREDIT,EMPLOYEE_PAYABLE,AMOUNT,应付员工`. Then rebuild/sync `app-erp-all/target/classes/_vfs/_init-data/erp_fin_voucher_template_line.csv` (KMS `walkFiles` excludes `target`, but runtime classpath copy should match). **Autonomy note:** this line is in the `accounting/finance` postings protected area = `plan-first` (owner doc `docs/design/finance/seed-data.md:33-34`, `docs/design/finance/posting.md`, `docs/design/finance/gl-mapping-rules.md`; tests `TestErpFinVoucherTemplateRender`, `TestErpFinPostingService`), so require plan audit + owner-doc/test evidence before applying; it is *not* a `model/*.orm.xml` protected-area change and does not need dual-agent-approval.

## 3. Protected-Area Risk Assessment

| Protected area (upstream `docs/context/ai-autonomy-policy.md` §保护区域, lines 67-75) | Touched by this proposal? | Assessment |
|---|---|---|
| `model/*.orm.xml` 模式 (`auto + dual-agent-approval`) | **No** | Zero ORM edits. All authoritative ORM columns/dicts stay intact; generator only reads them. |
| `model/*.api.xml` 契约 (`auto + dual-agent-approval`) | **No** | Zero API contract edits. Java Bean names unchanged. |
| `data deletion` (`auto + dual-agent-approval`) | **No** | Only 1 CSV cell value changed (`TOTAL`→`AMOUNT`); no rows/entities deleted. |
| external repos (`nop-chaos-flux` / `nop-chaos-next` / `nop-entropy`, `auto + dual-agent-approval`) | **No** | All changes confined to `/Volumes/data2/app/nop-app-erp`. |
| `accounting/finance` postings (`plan-first`) | **Yes (1 CSV line only)** | `erp_fin_voucher_template_line.csv:3` is finance seed data; requires plan-first evidence (owner doc + tests), not dual-agent-approval. Live posting provider unaffected. |
| `auth/permissions`, `deployment / external integrations` (`plan-first`) | **No** | Untouched. |

**Residual risk:** the generator sidecar must be validated against upstream ORM/dicts on every run (fail-loud) so future model evolution cannot silently reintroduce `docStatus` mis-labelling; `check-state-machine-proofs` baseline is unaffected because it does not consume `stateProp` (`tools/check-state-machine-proofs.mjs` only mentions `stateProp` inside `XDEF_TEXT` at line 30).

## 4. Dry-Run Evidence for Expected Counts

A non-destructive overlay (`/tmp/consensus-a-fsm-overlay` + `/tmp/consensus-a-erp-overlay`) applying exactly §2.1–§2.5 was checked with KMS's real checker:

- Before: `MC-06: 142 findings (fsm-unknown-state-prop=37, fsm-state-value-not-in-dict=101, fsm-entity-name-unmapped=2, fsm-unknown-entity=1, fsm-dict-missing=1)`, `MC-09: 2 findings (voucher-template-balance-unproven=1, voucher-template-vacuous=1)`.
- After overlay: `MC-06: 34 findings (fsm-dict-missing=33, fsm-state-value-not-in-dict=1)`, `MC-09: 1 findings (voucher-template-vacuous=1)`.
- Therefore **38 error → 0**, **104 warn → 2 warn** (one MC-06 `APPROVED` business ruling; one MC-09 resolved → 0), with 33 `fsm-dict-missing` info + 1 `voucher-template-vacuous` info (template 2 has no lines by design).

## 5. Concrete Verification Commands After Fix

Run from `/Volumes/data2/app/nop-app-erp`:
```bash
node tools/extract-state-machines.mjs                       # 105 beans, extracted=103, failed=0; deterministic regen
node tools/check-state-machine-proofs.mjs                   # models=107 failed=63, exit 1 (expected WI13 baseline, docs/context/project-context.md:53)
npm run check:state-machine-proofs:self-test                # exit 0
xmllint --noout state-machines/ct-contract.fsm.xml state-machines/inv-move.fsm.xml state-machines/generated/*.fsm.xml
mvn compile -DskipTests                                     # exit 0 (or ~/nop-ib/bin/ib-run check --paths <changed files> --json, exit=0)
```

Recompute KMS (from `/Volumes/data2/app/nop-app-kms`):
```bash
node tools/check-model-consistency.mjs --no-default-report --report _tmp/wi2/consistency.json
node tools/convergence.mjs --consistency _tmp/wi2/consistency.json --json
node tools/check-coverage.mjs --verify-convergence --out _tmp/wi2/convergence-check.json
npm run check:docs
```
**Expected counts:** `MC-06` = 34 (`fsm-dict-missing=33` info + `fsm-state-value-not-in-dict=1` warn on `ErpPrjProjectSettlementDocumentStateMachine`); `MC-09` = 1 (`voucher-template-vacuous=1` info); **error=0, warn=1, problems=1** (down from error=38, warn=104, problems=142). `convergence.mjs` with the current attribution list reports `unexplained=0` (its 5 attributed keys still cover the residual key `MC-06/fsm-state-value-not-in-dict`), but the attribution record must be regenerated/honestly annotated to reflect the new counts and the single unresolved business-ruling finding — **do not edit `tools/data/convergence-attribution.json` to fabricate zero**.

## 6. Open Item Requiring Human Business Ruling (out of scope for autonomous fix)

`ErpPrjProjectSettlement.docStatus` (`module-projects/model/app-erp-projects.orm.xml`) writer `doApprove` writes `APPROVED`, while shared dict `erp-prj/project-status` lacks `APPROVED` (`ErpPrjProjectSettlementDocumentStateMachine.java:29-31`). Resolution requires either (a) adding a dedicated dict + ORM column rebind, or (b) changing the writer to a dict-legal state (e.g. `COMPLETED`/`OPEN`) — both change business semantics and protected `model/*.orm.xml`. Left untouched by this decision.
