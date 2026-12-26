// src/types.ts — shared structural types across the knowledge-query service.

import type { ChunkKind } from './kinds.ts';
// chunk-kind single source lives in src/kinds.ts (audit P2-8); re-exported here so the
// config surface keeps one import point.
export type { ChunkKind };

export interface IndexConfig {
  root: string;
  'fts-tokenizer': 'unicode61' | 'trigram';
  'max-chunk-chars': number;
  'chunk-overlap': number;
  'embed-batch': number;
}

export interface EmbeddingConfig {
  adapter: 'none' | 'openai-compat' | 'hash';
  endpoint?: string;
  model?: string;
  'hash-dims'?: number;
  // startup liveness probe (see probeEmbedder): one round trip instead of a per-query tax
  probe?: boolean;
  'probe-timeout-ms'?: number;
  // service-side auto-degradation when the probe fails; the indexer always fails fast
  'degrade-on-probe-failure'?: boolean;
  // per-call outbound timeout (2026-10-19 audit P2-7): a runtime-hung endpoint otherwise
  // parks each request on undici's 300s headersTimeout; default max(10s, 500ms/text)
  'timeout-ms'?: number;
}

export interface RerankConfig {
  // 'llm' = LLM listwise rerank path (src/search.ts llmListwiseRerank; live config accepts
  // it since WI-DM2 — types drifted behind, 2026-10-19 audit P3-5)
  adapter: 'none' | 'openai-compat' | 'llm';
  endpoint?: string;
  model?: string;
  'class-boost'?: Record<string, number>;
}

export interface DeepSearchConfig {
  enabled: boolean;
  'seed-k': number;
  'seed-min-score': number;
  expansion: 'titles' | 'snippets';
  'max-terms': number;
  'max-expansions': number;
  weights: { seed: number; expansion: number };
  neighbors: number;
}

// ---- deterministic query-side enhancements + domain layer + LLM deepsearch ----
// (deepsearch design §2; validated in src/config.ts validateConfig)

export interface QueryUnderstandingConfig {
  enabled: boolean;
  'max-expansions': number;
}

// table-row: data/*.csv synthetic docs (WI-T1); question-view: gen-question-views
// derived answer chunks (WI-EX9) — see src/kinds.ts for the single-source set.

export interface DomainStructureConfig {
  enabled: boolean;
  'kinds-default': ChunkKind[];
}

export interface DomainGlossaryConfig {
  enabled: boolean;
  path: string;
  'use-for': ('query-expansion' | 'aspect-hints' | 'rerank-feature')[];
  debug: boolean;
}

export interface DomainBilingualConfig {
  enabled: boolean;
  path: string;
  'expand-queries': boolean;
}

export interface DomainConceptMapConfig {
  enabled: boolean;
  path: string;
  neighbors: number;
}

export interface DomainConfig {
  structure: DomainStructureConfig;
  glossary: DomainGlossaryConfig;
  bilingual: DomainBilingualConfig;
  conceptMap: DomainConceptMapConfig;
  /** data/*.csv synthetic table-row docs (WI-T1; validated in src/config.ts) */
  tables?: { enabled: boolean; 'max-rows'?: number };
}

export interface DeepsearchProviderConfig {
  adapter: 'openai-compat';
  'base-url': string;
  model: string;
  'api-key': string;
  'allow-remote-endpoint': boolean;
  params: { temperature: number; max_tokens: number };
  'timeout-ms': number;
}

export interface DeepsearchBudgetConfig {
  'max-rounds': number;
  'max-llm-calls': number;
  'max-input-chars': number;
  'max-output-chars': number;
  'wall-clock-ms': number;
  'max-evidence': number;
}

export interface DeepsearchConcurrencyConfig {
  'max-jobs': number;
  'max-llm-calls': number;
  'on-overflow': 'reject' | 'queue';
  'queue-depth': number;
}

export interface DeepsearchRetrievalConfig {
  'seed-k': number;
  'per-query-k': number;
  'max-queries-per-round': number;
  neighbors: number;
  'full-chapter-when-cut': boolean;
  'inherit-filter': boolean;
}

export interface DeepsearchSynthesisConfig {
  'require-citations': boolean;
  verify: 'exact-then-fuzzy';
  'rework-on-unsupported': number;
}

export interface DeepsearchConfig {
  enabled: boolean;
  engine: 'langgraph' | 'sequential';
  provider: DeepsearchProviderConfig;
  graph: { 'recursion-limit': number; 'max-concurrency': number };
  budget: DeepsearchBudgetConfig;
  concurrency: DeepsearchConcurrencyConfig;
  retrieval: DeepsearchRetrievalConfig;
  jobs: { db: string };
  synthesis: DeepsearchSynthesisConfig;
}

export interface SearchConfig {
  'rrf-k': number;
  weights: { text: number; vector: number };
  'candidate-factor': number;
  rerank: RerankConfig;
  'mmr-lambda': number;
  deep: DeepSearchConfig;
  queryUnderstanding: QueryUnderstandingConfig;
  // `kinds` / `contextBudget` removed 2026-10-19 (audit P2-6): validated but consumed by
  // nothing — served default kinds come from domain.structure['kinds-default'].
}

export interface ServerConfig {
  port: number;
  mcp: boolean;
  /** optional daily-rotating file log dir (WI-O1); env KQS_LOG_DIR overrides */
  'log-dir'?: string;
  /** WI-O2: bind address; non-loopback requires auth-token (validated at startup) */
  bind?: string;
  /** WI-O2: when set, every data/admin route requires `Authorization: Bearer <token>` */
  'auth-token'?: string;
  /** WI-E1: scoped per-identity tokens (validated + consumed by src/auth.ts) */
  'auth-tokens'?: Array<{ token: string; name?: string; scopes?: string[] }>;
  /** optional SQLite registry; enables NopAuth accounts, sessions and /r/ auth operations */
  'registry-db'?: string;
  /** NopAuthSession access-token TTL in seconds (default 43200); refresh TTL is twice this */
  'session-ttl-seconds'?: number;
  /** WI-O2: explicit cross-origin allowlist (default: same-origin only) */
  'cors-origins'?: string[];
  /** WI-O2: per-identity fixed-window buckets */
  'rate-limit'?: {
    'search-per-minute'?: number;
    'deepsearch-per-minute'?: number;
  };
  /** streamable-HTTP MCP endpoint at /mcp (validated in src/config.ts) */
  'mcp-http'?: boolean;
}

export interface TelemetryConfig {
  /** Overrides `<packageRoot>/telemetry`; absolute or relative to the package dir. */
  root?: string;
}

export interface NopResourcesConfig {
  /** One or more VFS roots (glob entries allowed); root order is priority order. */
  'vfs-root'?: string | string[];
}

export interface AppConfig {
  corpus: string;
  index: IndexConfig;
  embedding: EmbeddingConfig;
  search: SearchConfig;
  server: ServerConfig;
  domain: DomainConfig;
  deepsearch: DeepsearchConfig;
  /** nop-entropy VFS resource collector (owner doc § Nop Resource Index); empty/absent
   *  keeps the nop tables empty and the served graph degrades silently. */
  'nop-resources'?: NopResourcesConfig;
  /** optional path to a versioned YAML library registry (relative to the package dir) */
  libraries?: string;
  /** optional root for per-library telemetry ledgers (improvement design §6) */
  telemetry?: TelemetryConfig;
  [key: string]: unknown;
}

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface FilterCondition {
  field?: string;
  operator: string;
  value?: unknown;
  conditions?: FilterCondition[];
}

export interface DocRow {
  target: string;
  class: string | null;
  s5_at: string | null;
  content_version: string | null;
  indexed_at: number | null;
  chunk_count: number | null;
}

export interface ChunkInput {
  chapterFile: string;
  kind?: string;
  ord?: number;
  title?: string;
  summary?: string;
  keywords?: string[];
  pages?: number[];
  breadcrumb?: string[];
  imageRef?: string | null;
  text: string;
  region?: string | null;
  effective?: string | null;
}

// Language-neutral index seam (declared in store.ts alongside its first implementation).
// Type-only re-export: no runtime cycle with store.ts's `import type` of ChunkInput/DocRow.
export type { StorePort } from './store.ts';
