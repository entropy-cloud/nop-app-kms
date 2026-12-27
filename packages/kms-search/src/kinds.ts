// src/kinds.ts — chunk-kind single source (2026-10-19 audit P2-8): the same set was
// hand-written in config validation, the /search kinds whitelist, and search defaultKinds,
// while the indexer wrote 'question-view' chunks none of them accepted — indexed,
// embedded, and unreachable. Every kind gate imports from here.
export const CHUNK_KINDS = [
  'text',
  'image-text',
  'structure',
  'table-row',
  'question-view',
  'claim',
  'wiki',
  // M2-WI9: package-chunk kinds, registered from the real producers only (walk.ts
  // annotations/orm/model projections, config-corpus.ts, assembly-corpus.ts,
  // runtime-corpus.ts). Search's kind gate and config validation read this list, so
  // package chunks are now retrievable/filterable through /search with an explicit
  // kinds= request; the default kinds stay [text, image-text] (+table-row).
  'annotation',
  'orm-entity',
  'model-artifact',
  'config-key',
  'dictionary',
  'voucher-template',
  'assembly-bean',
  'xlib-tag',
  'biz-action',
  'runtime-summary',
  'runtime-page',
  'runtime-finding',
] as const;

export type ChunkKind = (typeof CHUNK_KINDS)[number];
