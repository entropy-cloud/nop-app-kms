#!/usr/bin/env node
// artifact-graph-walk.mjs — M2-WI5 acceptance walk (audit §6 E-5; plan Phase 3
// Exit criteria). From a chosen `orm-field` node the walk must reach:
//   1. the view-col that displays it        (displays)
//   2. the dict that validates it           (validates-by-dict)
//   3. a java-method that touches it        (multi-hop: displays → page →
//      binds-by-name → xbiz-action → injects → bean → derives-from → java-method)
// Traversal is undirected over the loaded artifact graph (same semantics as the
// graph navigation surface). Zero-LLM, deterministic: the first orm-field (id asc)
// satisfying all three legs wins; per-leg hops and an example path are printed.
//
//   node tools/artifact-graph-walk.mjs [--db <sqlite>] [--field <nodeId>] [--max-depth 6]
//
// Exit codes: 0 walk satisfied; 1 no field satisfies the walk; 2 usage error.

import { existsSync } from 'node:fs';
import process from 'node:process';
import { loadArtifactGraph, resetArtifactGraphCache } from '../packages/kms-search/src/graph.ts';

function parseArgs(argv) {
  const args = { db: 'packages/kms-search/index-data/artifact-graph.sqlite', field: null, maxDepth: 6 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') args.db = argv[++i];
    else if (a === '--field') args.field = argv[++i];
    else if (a === '--max-depth') args.maxDepth = Number(argv[++i]);
    else throw new Error(`artifact-graph-walk: unknown argument ${a}`);
  }
  if (!Number.isFinite(args.maxDepth) || args.maxDepth < 1)
    throw new Error('artifact-graph-walk: --max-depth must be a positive integer');
  return args;
}

/** BFS from `start`; returns hop distance + one example path to the nearest node
 *  whose incoming edge kind is `edgeKind` (or any target node when edgeKind null). */
function walkTo(graph, start, isGoal, maxDepth) {
  if (!graph.nodes.has(start)) return null;
  const prev = new Map([[start, null]]);
  let frontier = [start];
  for (let d = 0; d < maxDepth && frontier.length; d++) {
    const next = [];
    for (const id of frontier) {
      for (const e of graph.adj.get(id) ?? []) {
        if (prev.has(e.to)) continue;
        prev.set(e.to, { from: id, edge: e });
        if (isGoal(e.to, e)) {
          const path = [];
          let cur = e.to;
          while (cur !== null) {
            const step = prev.get(cur);
            path.push({ node: cur, via: step ? step.edge : null });
            cur = step ? step.from : null;
          }
          path.reverse();
          return { hops: d + 1, path };
        }
        next.push(e.to);
      }
    }
    frontier = next;
  }
  return null;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message));
    process.exit(2);
  }
  if (!existsSync(args.db)) {
    console.error(`artifact-graph-walk: db not found: ${args.db} — run tools/build-artifact-graph.mjs first`);
    process.exit(2);
  }
  resetArtifactGraphCache();
  const graph = loadArtifactGraph(args.db);
  if (!graph) {
    console.error(`artifact-graph-walk: no artifact graph tables in ${args.db}`);
    process.exit(2);
  }
  const fields = args.field
    ? [args.field]
    : [...graph.nodes.values()]
        .filter((n) => n.kind === 'orm-field')
        .map((n) => n.id)
        .sort();
  for (const fieldId of fields) {
    // display + validation legs must be DIRECT edges of the walked field (the dict
    // that validates IT, the view-col that displays IT); the java-method leg is the
    // audited multi-hop join (displays → binds-by-name → injects → derives-from)
    const direct = (_id, e) => e.from === fieldId;
    const viewCol = walkTo(graph, fieldId, (id, e) => direct(id, e) && e.kind === 'displays' && id.startsWith('view-col:'), args.maxDepth);
    const dict = walkTo(graph, fieldId, (id, e) => direct(id, e) && e.kind === 'validates-by-dict' && id.startsWith('dict:'), args.maxDepth);
    const method = walkTo(graph, fieldId, (id) => id.startsWith('java-method:'), args.maxDepth);
    if (viewCol && dict && method) {
      const fmt = (w) => w.path.map((s) => (s.via ? `-(${s.via.kind})-> ${s.node}` : s.node)).join(' ');
      console.log(`walk ok from ${fieldId}`);
      console.log(`  displays         (${viewCol.hops} hops): ${fmt(viewCol)}`);
      console.log(`  validates-by-dict(${dict.hops} hops): ${fmt(dict)}`);
      console.log(`  java-method      (${method.hops} hops): ${fmt(method)}`);
      process.exit(0);
    }
  }
  console.error('artifact-graph-walk: no orm-field reaches view-col + dict + java-method within depth ' + args.maxDepth);
  process.exit(1);
}

main();
