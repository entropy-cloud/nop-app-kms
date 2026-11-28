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
] as const;

export type ChunkKind = (typeof CHUNK_KINDS)[number];
