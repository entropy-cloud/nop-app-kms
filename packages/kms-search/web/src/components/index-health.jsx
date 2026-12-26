// src/components/index-health.jsx — the KPI tiles, coverage meter and freshness list.
//
// Coverage is the number that decides whether the vector channel can answer at all: a
// chunk without a vector is invisible to it, silently, so it gets a meter and a warning
// colour rather than sitting in a table.

import { fmtInt, fmtMs, fmtAgo } from '../api.js';

function Tile({ k, v, sub, cls }) {
  return (
    <div className={`kpi ${cls || ''}`}>
      <div className="k">{k}</div>
      <div className="v">
        {v}
        {sub ? <small> {sub}</small> : null}
      </div>
    </div>
  );
}

function Row({ k, v, cls }) {
  return (
    <div className="line">
      <span>{k}</span>
      <b className={cls}>{v}</b>
    </div>
  );
}

export default function IndexHealth({ stats }) {
  if (!stats) return <div className="muted">Loading index statistics…</div>;

  const cov = stats.coverage || {};
  const covPct = cov.pct ?? 0;
  const complete = (cov.pending || 0) === 0 && covPct >= 100;
  const stale = (stats.freshness?.stale || []).length;
  const missing = (stats.freshness?.missing || []).length;

  return (
    <>
      <div className="kpi-row">
        <Tile
          k="Documents"
          v={fmtInt(stats.index.docs)}
          sub={`/ ${fmtInt(stats.freshness.walked)}`}
        />
        <Tile k="Chunks" v={fmtInt(stats.index.chunk_count)} />
        <Tile
          k="Vectors"
          v={fmtInt(cov.vectors)}
          sub={covPct ? `${covPct}%` : ''}
          cls={complete ? 'ok' : cov.vectors ? 'warn' : 'bad'}
        />
        <Tile
          k="Index size"
          v={stats.index_bytes != null ? (stats.index_bytes / 1048576).toFixed(0) : '—'}
          sub="MB"
        />
      </div>

      <div className="meter">
        <div className="track">
          <div className={`fill ${complete ? '' : 'warn'}`} style={{ width: `${covPct}%` }} />
        </div>
        <div className="cap">
          <span>
            Vector coverage <b>{covPct}%</b>
          </span>
          <span>
            {complete
              ? `${fmtInt(cov.vectors)} / ${fmtInt(cov.chunks)} · complete`
              : `${fmtInt(cov.vectors)} / ${fmtInt(cov.chunks)} · ${fmtInt(cov.pending)} missing`}
          </span>
        </div>
      </div>

      <div className="fresh">
        <Row
          k="freshness"
          v={`${fmtInt(stats.index.docs)}/${fmtInt(stats.freshness.walked)} indexed`}
          cls={stale ? 'warn' : 'good'}
        />
        <Row k="stale docs" v={fmtInt(stale)} cls={stale ? 'warn' : 'good'} />
        <Row k="orphan docs" v={fmtInt(missing)} cls={missing ? 'warn' : 'good'} />
        <Row k="last indexed" v={fmtAgo(stats.build?.last_index_at)} />
        {stats.build?.last_build_ms != null ? (
          <Row k="build time" v={fmtMs(stats.build.last_build_ms)} />
        ) : null}
        {stats.build?.embed_model ? (
          <Row
            k="embedding"
            v={
              stats.build.embed_dim
                ? `${stats.build.embed_model} · ${stats.build.embed_dim}d`
                : stats.build.embed_model
            }
          />
        ) : null}
      </div>

      {stale || missing ? (
        <ul className="doclist">
          {(stats.freshness?.stale || []).slice(0, 12).map((t) => (
            <li key={`s-${t}`}>stale {t}</li>
          ))}
          {(stats.freshness?.missing || []).slice(0, 12).map((t) => (
            <li key={`m-${t}`}>orphan {t}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
