# Architecture Diagram Prompt

Use this prompt when a system's architecture, trust boundary, evidence chain, or control flow needs a diagram that stays faithful to its owner docs and code. Draw it as hand-authored vector markup (inline SVG, or Mermaid / HTML where that represents the structure more faithfully) — never as a generated picture.

The goal is a diagram a reviewer can check against the source, not a decorative illustration. This prompt defines judgment criteria; representation, layout, and rendering choices belong to the drawing context.

## When not to use

- decorative artwork or a generated image was requested
- the answer is a status ledger, roadmap state, or clearer as prose or a table
- no source exists to check the claims against — the diagram would be speculative

## Fact and honesty criteria

- **Source first.** Read the owner doc and, when claims concern runtime behavior, the code or contract that implements it. Cross-check numbers across sources instead of silently picking one; when doc and code diverge, follow `docs/age-guides/doc-organization.md` for conflict resolution and show current behavior with the divergence noted.
- **Traceable nodes and edges.** Every box, arrow, and boundary must map to something in the source. Do not invent components or add an edge to complete a layout. Aggregate many similar elements only with an explicit count and its source.
- **Shape follows reality.** Let the actual topology choose the representation: layers/containment, sequential flow, feedback loops, message bus with concurrent subscribers, hub-and-spoke or dependency mesh, protocol interleaving, state transition. Preserve bidirectional edges and return paths when they are part of the architecture. If one diagram cannot carry the truth cleanly, split it rather than compress away essential relations; companion diagrams should state which question each answers and cross-reference each other.
- **One idea per diagram.** State the question the diagram answers; omit everything that does not serve it. Node count, tier width, and color count are consequences of that scope, not targets.
- **Guarantee levels stay honest.** Where a claim concerns verification or safety, mark the trust boundary, TCB, and exclusions only when the source defines them — never fabricate them. State the basis of each claim in words instead of relying on visual implication: distinguish a claim reproducible from the cited closed structure with its assumptions and scope stated, a mechanical measurement or artifact check, and a judgment or inherited assertion whose evidence is unavailable in the current checkout (label the latter inherited / unreplayed with its source and basis). A SHA-256 manifest check establishes artifact identity, not a re-run of a proof; an unverified component is not proved because it sits inside a verified-colored container. Never let color, containment, or visual proximity imply a causal or proof relationship the source does not assert.
- **Visible semantics.** Do not rely on color alone to carry meaning; label boundary types, edge directions, and guarantee levels in text. Preserve standard acronyms (TCB, ABI, SHA-256) even when a style guide prefers sentence case.

## Visual quality

Follow the visual design guide loaded by the rendering context for its current variables, sizing, contrast, and accessibility rules — do not copy that guide into this repository, since another surface owns it and it changes. Aim for a flat, readable, theme-safe diagram with no clipped or overlapping text, no arrow crossing a label, and no more color identities than the argument needs.

Distinguish delivery forms:

- **Inline visual** uses the host's theme variables and classes so it survives light/dark switching. Mermaid and HTML are inline forms; escape their special characters in node and message labels.
- **Saved `.svg` asset** must be self-contained — explicit theme-safe styling with no host CSS variables or `context-stroke` — so a standard renderer can open it outside the chat host; validate it by actually rendering once.

## Before delivering

- Can every node and arrow be traced to the source, and did layout pressure drop any essential loop, bidirectional edge, or causal direction?
- Does the diagram answer its stated question without implying stronger guarantees than the evidence supports?
- Are trust boundary, TCB, exclusions, and evidence categories labeled accurately where the subject requires them?
- If saved as a file, does it render standalone and stay readable in both light and dark themes?

## Placement and routing

Default to an inline visual with the explanation in normal response text. When a durable `.svg` asset is requested, place it alongside the owning document. Use the real verification commands recorded in `docs/context/project-context.md`; the doc-hygiene scripts (`tools/check-doc-references.mjs`, `tools/check-doc-timeliness.mjs`, `tools/check-docs-garbled.mjs`) check reference existence, timeliness syntax patterns, and encoding of git-tracked docs — not diagram syntax or rendering. `check-doc-references.mjs` requires all its doc roots to exist and `check-docs-garbled.mjs` writes reports under `_tmp/docs-garbled-check/`; validate the diagram separately.

This is a drawing method, not an owner doc: technical structure comes from `docs/architecture/`, behavior from `docs/design/`, and task routing from `AGENTS.md`.
