// src/components/baseline-panel.jsx — Appendix A, visualized.
//
// /baseline returns the parsed fixture, so the console shows the same expectation the
// frozen test asserts — including the nested degraded/live blocks that a line-oriented
// client parser used to mis-read (it reported "(未冻结)" and marked the cross-lingual
// sentinels FAIL while the server-side run passed them).

import { useState } from 'react';
import { Play } from 'lucide-react';
import { jfetch } from '../api.js';

export default function BaselinePanel({ searchRunner }) {
  const [out, setOut] = useState(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    setOut(<div className="muted">Rerunning…</div>);
    try {
      const baseline = await jfetch('/baseline');
      const queries = baseline.queries || [];
      const rows = [];
      let pass = 0;
      for (const q of queries) {
        const live = q.expect?.live?.top_doc;
        const expectDoc = live
          ? `live: ${live}`
          : q.expect?.top_doc ||
            (q.expect?.degraded?.total !== undefined
              ? `degraded: ${q.expect.degraded.total}`
              : '—');
        let actual = '—';
        let ok = false;
        try {
          const r = await searchRunner({ q: q.q, limit: 3, filter: q.filter || undefined });
          const top = r.results[0];
          if (live) {
            actual = top ? top.doc : '(no hit)';
            ok = Boolean(top) && top.doc === live;
            const kind = q.expect?.live?.top_kind || q.expect?.top_kind;
            if (kind && top) ok = ok && top.kind === kind;
          } else if (q.expect?.degraded?.total !== undefined && r.degraded?.vector) {
            actual = `${r.total} hits`;
            ok = r.total === q.expect.degraded.total;
          } else if (q.expect?.top_doc) {
            actual = top ? top.doc : '(no hit)';
            ok = Boolean(top) && top.doc === q.expect.top_doc;
            if (q.expect?.top_kind && top) ok = ok && top.kind === q.expect.top_kind;
          }
        } catch (e) {
          actual = `error: ${e.message}`;
        }
        if (ok) pass += 1;
        rows.push(
          <tr key={q.id}>
            <td className="mono">{q.id}</td>
            <td>{q.q}</td>
            <td className="mono">{expectDoc}</td>
            <td className="mono">{actual}</td>
            <td className={ok ? 'pass' : 'fail'}>{ok ? 'PASS' : 'FAIL'}</td>
          </tr>,
        );
      }
      setOut(
        <>
          <div className="line">
            {pass}/{queries.length} passed
          </div>
          <div className="scroll">
            <table className="data">
              <thead>
                <tr>
                  {['#', 'Query', 'Expected', 'Actual top-doc', 'Verdict'].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>{rows}</tbody>
            </table>
          </div>
        </>,
      );
    } catch (e) {
      setOut(<div className="status-err">Baseline truth failed to load: {e.message}</div>);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="cardhead">
        <h2>Appendix A baseline</h2>
        <div className="spacer" />
        {out ? (
          <span className="faint" id="baseline-summary" style={{ font: '10px var(--mono)' }} />
        ) : null}
        <button className="btn sm" type="button" onClick={run} disabled={busy}>
          <Play size={12} aria-hidden /> Run
        </button>
      </div>
      <div className="cardbody">
        <div className="hint">
          Same truth as <code>tests/fixtures/queries.yaml</code>, visualized: expected top-doc vs
          actual top-doc. #9/#10 are Chinese-query→English-corpus cross-lingual sentinels that need
          the vector channel.
        </div>
        <div id="baseline-out" style={{ marginTop: 11 }}>
          {out}
        </div>
      </div>
    </section>
  );
}
