// src/main.jsx — console entry point.
//
// React 19 + Vite, no framework beyond that; all state lives here and is passed down, so a
// component never reaches for the DOM it was given.

import { useState, useEffect, useCallback, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { jfetch, activate } from './api.js';
import StatusBar from './components/status-bar.jsx';
import IndexHealth from './components/index-health.jsx';
import { CorpusDistribution, ServiceRuntime } from './components/distribution.jsx';
import Playground, { buildRequest, EXAMPLES } from './components/playground.jsx';
import HitCard from './components/hit-card.jsx';
import DocPanel from './components/doc-panel.jsx';
import BaselinePanel from './components/baseline-panel.jsx';
import IndexMaintenance from './components/index-maintenance.jsx';

const DEFAULT_PARAMS = {
  q: '',
  limit: 8,
  f_org: '',
  f_system: '',
  f_doc: '',
  f_class: '',
  f_kind: '',
  ch_text: true,
  ch_vector: true,
  debug: false,
  rerank_off: false,
  wt: 0.5,
  wv: 0.5,
  lambda: 0.7,
  rrf: '60',
  factor: '10',
  deep_on: false,
  deep_seedk: '8',
  deep_minscore: '0.35',
  deep_neighbors: '1',
  deep_mode: 'titles',
};

function readParams() {
  const url = new URLSearchParams(location.search);
  const next = { ...DEFAULT_PARAMS };
  const q = url.get('q');
  if (!q) return next;
  next.q = q;
  if (url.get('deep') === '1') next.deep_on = true;
  const limit = Number(url.get('limit'));
  if (limit) next.limit = limit;
  for (const [key, field] of [
    ['org', 'f_org'],
    ['system', 'f_system'],
    ['class', 'f_class'],
    ['kind', 'f_kind'],
    ['doc', 'f_doc'],
  ]) {
    const v = url.get(key);
    if (v) next[field] = v;
  }
  return next;
}

function App() {
  const [params, setParams] = useState(readParams);
  const [health, setHealth] = useState(null);
  const [stats, setStats] = useState(null);
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState(readHistory);
  const [doc, setDoc] = useState(() => new URLSearchParams(location.search).get('doc'));
  // the hit whose "structure" link opened the panel; lets the panel render inline, right
  // under that hit, instead of at the bottom of the column
  const [docHitKey, setDocHitKey] = useState(null);
  const [scope, setScope] = useState(null);
  const [dark, setDark] = useState(readTheme);
  const [chapterCache] = useState(() => new Map());

  // theme
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('kqs-theme', dark ? 'dark' : 'light');
  }, [dark]);

  // polling: statistics refresh while the console is open
  const refresh = useCallback(async () => {
    await Promise.allSettled([
      jfetch('/health')
        .then(setHealth)
        .catch(() => setHealth({ ok: false })),
      jfetch('/stats')
        .then(setStats)
        .catch(() => {}),
    ]);
  }, []);

  async function loadChapter(d, file) {
    const key = d + '\u0000' + file;
    if (chapterCache.has(key)) return;
    try {
      const ch = await jfetch(
        `/chapter?doc=${encodeURIComponent(d)}&file=${encodeURIComponent(file)}`,
      );
      chapterCache.set(key, { text: ch.text || '' });
      setResult((r) => (r ? { ...r } : r));
      setStats((s) => (s ? { ...s } : s));
    } catch (e) {
      chapterCache.set(key, { text: `Load failed: ${e.message}` });
      setResult((r) => (r ? { ...r } : r));
    }
  }

  const runWith = useCallback(
    async (p) => {
      setRunning(true);
      try {
        const r = await jfetch('/search', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(buildRequest(p)),
        });
        setResult(r);
        const q = p.q.trim();
        if (q) {
          const next = [q, ...history.filter((x) => x !== q)].slice(0, 20);
          setHistory(next);
          localStorage.setItem('kqs-history', JSON.stringify(next));
        }
      } catch (e) {
        setResult({ results: [], degraded: {}, error: e.message });
      } finally {
        setRunning(false);
      }
    },
    [history],
  );

  const run = useCallback(() => runWith(params), [params, runWith]);

  const clearHistory = useCallback(() => {
    setHistory([]);
    localStorage.removeItem('kqs-history');
  }, []);

  const pickHistory = useCallback(
    (h) => {
      setParams((p) => ({ ...p, q: h }));
      setTimeout(run, 0);
    },
    [run],
  );

  const clearScope = useCallback(() => {
    setScope(null);
    setTimeout(run, 0);
  }, [run]);

  const pickExample = useCallback(
    (q) => {
      setParams((p) => ({ ...p, q }));
      setTimeout(run, 0);
    },
    [run],
  );

  // mount: start polling and, for deep links, replay the URL query once
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 15000);
    if (params.q) setTimeout(run, 0);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onFilter = useCallback(
    (depth, value) => {
      setParams((p) => ({
        ...p,
        f_org: depth === 0 ? value : p.f_org,
        f_system: depth === 1 ? value : p.f_system,
      }));
      // the filter applies on the next run; trigger it so the click is immediate
      setTimeout(run, 0);
    },
    [run],
  );

  const cov = stats?.coverage || {};

  return (
    <>
      <StatusBar
        healthOk={Boolean(health?.ok)}
        uptimeMs={(health?.uptime_s || 0) * 1000}
        vectors={cov.vectors}
        vectorsMissing={cov.pct != null && cov.pct < 100 ? cov.pending : 0}
        dark={dark}
        onToggleTheme={() => setDark((v) => !v)}
        onRebuild={() =>
          document.getElementById('maintenance-card')?.scrollIntoView({ behavior: 'smooth' })
        }
        rebuilding={false}
      />
      <div className="app-grid">
        <aside className="side">
          <section className="card">
            <div className="cardhead">
              <h2>Index health</h2>
              <div className="spacer" />
              <span className="faint" style={{ font: '10px var(--mono)' }}>
                {stats?.build?.last_index_at ? stats.build.last_index_at.slice(0, 10) : ''}
              </span>
            </div>
            <div className="cardbody">
              <IndexHealth stats={stats} />
            </div>
          </section>

          <section className="card">
            <div className="cardhead">
              <h2>Corpus distribution</h2>
              <div className="spacer" />
              <span className="faint" style={{ font: '10px var(--mono)' }}>
                chunks
              </span>
            </div>
            <div className="cardbody">
              <CorpusDistribution stats={stats} />
            </div>
          </section>

          <section className="card">
            <div className="cardhead">
              <h2>Service runtime</h2>
            </div>
            <div className="cardbody">
              <ServiceRuntime health={health} stats={stats} />
            </div>
          </section>

          <section className="card">
            <div className="cardhead">
              <h2>Query history</h2>
              <div className="spacer" />
              <button className="linkish" type="button" onClick={clearHistory}>
                Clear
              </button>
            </div>
            <div className="cardbody">
              <ul className="doclist" id="history-list">
                {history.length ? (
                  history.map((h) => (
                    <li
                      key={h}
                      role="button"
                      tabIndex={0}
                      style={{ cursor: 'pointer' }}
                      title="click to search again"
                      onClick={() => pickHistory(h)}
                      onKeyDown={activate(() => pickHistory(h))}
                    >
                      {h}
                    </li>
                  ))
                ) : (
                  <li className="faint">No queries yet</li>
                )}
              </ul>
            </div>
          </section>
        </aside>

        <main className="main">
          <Playground
            params={params}
            setParams={setParams}
            onRun={run}
            result={result}
            running={running}
          />

          {scope ? (
            <div className="scopebar">
              <span>
                Chapter scope: {scope.doc} › {scope.chapter}
              </span>
              <span className="grow" />
              <button className="linkish" type="button" onClick={clearScope}>
                Clear scope
              </button>
            </div>
          ) : null}

          {!result || !result.results?.length ? (
            <section className="card">
              <div className="cardbody">
                <div className="empty">
                  <div style={{ fontSize: 14, color: 'var(--text-2)', marginBottom: 6 }}>
                    Enter a query to search
                  </div>
                  <div style={{ maxWidth: 520, margin: '0 auto' }}>
                    Hit cards carry full provenance (doc · chapter · PDF pages · text hash), a
                    per-channel breakdown of what contributed to the ranking, and term highlighting.
                  </div>
                  <div className="examples">
                    <span className="lbl">Try</span>
                    {EXAMPLES.map((e) => (
                      <span
                        key={e.q}
                        role="button"
                        tabIndex={0}
                        title={e.note}
                        onClick={() => pickExample(e.q)}
                        onKeyDown={activate(() => pickExample(e.q))}
                      >
                        {e.q}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          ) : (
            <section className="card">
              <div className="cardbody">
                <div className="resultmeta">
                  <span>hits {result.total}</span>
                  <span>
                    server{' '}
                    {result.timings?.totalMs != null
                      ? `${Math.round(result.timings.totalMs)}ms`
                      : '—'}
                  </span>
                  {result.timings?.deepMs != null ? (
                    <span>deep {Math.round(result.timings.deepMs)}ms</span>
                  ) : null}
                  <span>rerankMode {result.rerankMode || '—'}</span>
                  {result.degraded?.text || result.degraded?.vector ? (
                    <span style={{ color: 'var(--warn)' }}>
                      degraded text={String(result.degraded.text)} vector=
                      {String(result.degraded.vector)}
                    </span>
                  ) : null}
                </div>
                {result.results.map((hit) => (
                  <Fragment key={hitKey(hit)}>
                    <HitCard
                      hit={hit}
                      query={params.q}
                      onFilter={onFilter}
                      onOpenDoc={(d) => {
                        setDoc(d);
                        setDocHitKey(hitKey(hit));
                      }}
                      chapterCache={chapterCache}
                      onLoadChapter={loadChapter}
                    />
                    {/* the panel renders inline, directly under the hit whose "structure"
                        link was clicked — a panel at the bottom of the column means an
                        operator who clicked the 5th result has to scroll past 4 to see it */}
                    {doc && docHitKey === hitKey(hit) ? (
                      <DocPanel
                        doc={doc}
                        onClose={() => {
                          setDoc(null);
                          setDocHitKey(null);
                        }}
                        onViewChunks={(d, ch) => {
                          setScope({ doc: d, chapter: ch });
                          setDoc(null);
                          setDocHitKey(null);
                          setTimeout(run, 0);
                        }}
                        chapterCache={chapterCache}
                        onLoadChapter={loadChapter}
                      />
                    ) : null}
                  </Fragment>
                ))}
              </div>
            </section>
          )}

          {doc && !docHitKey ? (
            <DocPanel
              doc={doc}
              onClose={() => setDoc(null)}
              onViewChunks={(d, ch) => {
                setScope({ doc: d, chapter: ch });
                setDoc(null);
                setTimeout(run, 0);
              }}
              chapterCache={chapterCache}
              onLoadChapter={loadChapter}
            />
          ) : null}

          <BaselinePanel searchRunner={runWith} />

          <div id="maintenance-card">
            <IndexMaintenance onDone={refresh} />
          </div>
        </main>
      </div>
    </>
  );
}

const hitKey = (hit) => `${hit.source.doc}\u0000${hit.source.chapter_file}\u0000${hit.kind}`;

function readTheme() {
  const url = new URLSearchParams(location.search).get('theme');
  if (url) return url === 'dark';
  return localStorage.getItem('kqs-theme') === 'dark';
}

function readHistory() {
  try {
    return JSON.parse(localStorage.getItem('kqs-history') || '[]');
  } catch {
    return [];
  }
}

createRoot(document.getElementById('root')).render(<App />);
