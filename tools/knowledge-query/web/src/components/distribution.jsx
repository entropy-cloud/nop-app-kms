// src/components/distribution.jsx — corpus distribution and the service runtime block.
//
// Rendered as CSS bars: the console has a zero-dependency rule, so no chart library.

import { fmtInt, fmtMs } from '../api.js';

function Bar({ name, chunks, max }) {
  return (
    <div className="row">
      <div className="name" title={name}>
        {name}
      </div>
      <div className="bar">
        <i style={{ width: `${Math.max(2, (chunks / max) * 100)}%` }} />
      </div>
      <div className="n">{fmtInt(chunks)}</div>
    </div>
  );
}

export function CorpusDistribution({ stats }) {
  if (!stats?.distribution) return <div className="muted">Loading…</div>;
  const byOrg = stats.distribution.byOrg || [];
  const maxOrg = Math.max(1, ...byOrg.map((r) => r.chunks));

  return (
    <>
      <span className="sub">By card organization</span>
      <div className="dist">
        {byOrg.map((r) => (
          <Bar key={r.org} name={r.org} chunks={r.chunks} max={maxOrg} />
        ))}
      </div>

      <span className="sub" style={{ marginTop: 14 }}>
        By document class
      </span>
      <div className="chips">
        {(stats.distribution.byClass || []).map((r) => (
          <span key={r.class} className={`chip ${String(r.class).toLowerCase()}`}>
            <b>{fmtInt(r.docs)}</b> docs · {fmtInt(r.chunks)} chunks{' '}
            <span className="faint">[{r.class}]</span>
          </span>
        ))}
      </div>

      <span className="sub" style={{ marginTop: 14 }}>
        By chunk kind
      </span>
      <div className="chips">
        {(stats.distribution.byKind || []).map((r) => (
          <span key={r.kind} className="chip">
            <b>{fmtInt(r.chunks)}</b> <span className="faint">{r.kind}</span>
          </span>
        ))}
      </div>
    </>
  );
}

function Row({ k, v }) {
  return (
    <div className="line">
      <span>{k}</span>
      <b>{v}</b>
    </div>
  );
}

export function ServiceRuntime({ health, stats }) {
  const c = health?.config || {};
  const svc = stats?.service || {};
  const lat = svc.latency || {};

  return (
    <div className="fresh">
      <Row k="uptime" v={fmtMs(health?.uptime_s ? health.uptime_s * 1000 : null)} />
      <Row k="corpus" v={c.corpus || '—'} />
      <Row
        k="embedding"
        v={
          c.embedding?.model
            ? `${c.embedding.model} · ${c.embedding.adapter}`
            : c.embedding?.adapter || '—'
        }
      />
      {/* /health exposes a flat, sanitized config (not the nested config.mjs tree) */}
      <Row k="tokenizer" v={c.fts_tokenizer ?? '—'} />
      <Row k="max-chunk" v={c.max_chunk_chars ?? '—'} />
      <Row k="rerank" v={c.search?.rerank_adapter ?? '—'} />
      <Row k="rrf-k" v={c.search?.rrf_k ?? '—'} />
      <Row k="mmr-lambda" v={c.search?.mmr_lambda ?? '—'} />
      <Row k="requests" v={fmtInt(svc.requests_served)} />
      <Row k="latency p50 / p95" v={`${fmtMs(lat.p50)} / ${fmtMs(lat.p95)}`} />
      {svc.reindex ? (
        <Row
          k="reindex job"
          v={`${svc.reindex.status}${svc.reindex.mode ? ` · ${svc.reindex.mode}` : ''}${svc.reindex.elapsed_ms ? ` · ${fmtMs(svc.reindex.elapsed_ms)}` : ''}`}
        />
      ) : null}
    </div>
  );
}
