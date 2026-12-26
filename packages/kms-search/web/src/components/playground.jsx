// src/components/playground.jsx — the query form.
//
// Only the keys the operator actually moved are sent, so the service keeps its own config
// for everything else; that is also what keeps the console a thin client.

import { useState } from 'react';
import { Search } from 'lucide-react';
import DeepTrace from './deep-trace.jsx';

const EXAMPLES = [
  { q: 'interchange fee table', note: 'English' },
  { q: 'response code 05 meaning', note: 'code lookup' },
  { q: '交换费 费率表', note: 'CN to EN corpus' },
  { q: '响应码 含义', note: 'CN to EN corpus' },
  { q: 'how is a fee assessed', note: 'natural question' },
];

export default function Playground({ params, setParams, onRun, result, running }) {
  const [showParams, setShowParams] = useState(false);
  const [showDeep, setShowDeep] = useState(false);
  const p = params;

  const set = (k) => (e) =>
    setParams({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  const filter = buildFilter(p);
  const deepRequested = Boolean(result?.deep?.enabled);

  return (
    <section className="card">
      <div className="cardhead">
        <h2>Query playground</h2>
        <div className="spacer" />
        <span className="faint" style={{ font: '10px var(--mono)' }}>
          text + vector hybrid retrieval
        </span>
      </div>
      <div className="cardbody">
        <form
          id="search-form"
          onSubmit={(e) => {
            e.preventDefault();
            onRun();
          }}
        >
          <div className="searchbar">
            <div className="q">
              <input
                type="text"
                id="q"
                value={p.q}
                onChange={set('q')}
                placeholder="Try: interchange fee table · 交换费 费率表 · response code 05"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <select
              className="mini"
              id="limit"
              value={p.limit}
              onChange={set('limit')}
              title="results to return"
            >
              <option value={5}>5</option>
              <option value={8}>8</option>
              <option value={12}>12</option>
              <option value={20}>20</option>
              <option value={50}>50</option>
            </select>
            <button className="btn primary" type="submit" disabled={running || !p.q.trim()}>
              <Search size={14} strokeWidth={2.2} aria-hidden /> Search
            </button>
          </div>

          <div className="filterrow">
            {[
              ['org', 'ORG'],
              ['system', 'SYSTEM'],
              ['doc', 'DOC'],
            ].map(([k, label]) => (
              <div className="field" key={k}>
                <label htmlFor={`f-${k}`}>{label}</label>
                <input
                  type="text"
                  className="mini"
                  id={`f-${k}`}
                  value={p[`f_${k}`]}
                  onChange={set(`f_${k}`)}
                  spellCheck={false}
                />
              </div>
            ))}
            <div className="field">
              <label htmlFor="f-class">CLASS</label>
              <select className="mini" id="f-class" value={p.f_class} onChange={set('f_class')}>
                <option value="">—</option>
                {['A', 'B', 'C', 'D', 'E'].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="f-kind">KIND</label>
              <select className="mini" id="f-kind" value={p.f_kind} onChange={set('f_kind')}>
                <option value="">—</option>
                <option value="text">text</option>
                <option value="image-text">image-text</option>
              </select>
            </div>
          </div>

          <details
            className="panel"
            open={showParams}
            onToggle={(e) => setShowParams(e.currentTarget.open)}
          >
            <summary>
              Request-level overrides <span className="tag">this request only</span>
            </summary>
            <div className="panelbody">
              <div className="grid2">
                <div>
                  <span className="sub">Channels · degradation drill</span>
                  <div className="toggleline">
                    <label>
                      <input
                        type="checkbox"
                        id="ch-text"
                        checked={p.ch_text}
                        onChange={set('ch_text')}
                      />{' '}
                      text channel
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        id="ch-vector"
                        checked={p.ch_vector}
                        onChange={set('ch_vector')}
                      />{' '}
                      vector channel
                    </label>
                    <label>
                      <input type="checkbox" id="dbg" checked={p.debug} onChange={set('debug')} />{' '}
                      debug detail
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        id="rr-off"
                        checked={p.rerank_off}
                        onChange={set('rerank_off')}
                      />{' '}
                      rerank off
                    </label>
                  </div>
                  <div className="slider" style={{ marginTop: 11 }}>
                    <Slider label="weights.text" value={p.wt} onChange={set('wt')} />
                    <Slider label="weights.vector" value={p.wv} onChange={set('wv')} />
                    <Slider label="mmr-lambda" value={p.lambda} onChange={set('lambda')} />
                  </div>
                </div>
                <div>
                  <span className="sub">Fusion parameters</span>
                  <div className="filterrow" style={{ marginTop: 0 }}>
                    <div className="field">
                      <label htmlFor="rrf">rrf-k</label>
                      <input
                        type="text"
                        className="mini tiny"
                        id="rrf"
                        value={p.rrf}
                        onChange={set('rrf')}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="factor">cand.factor</label>
                      <input
                        type="text"
                        className="mini tiny"
                        id="factor"
                        value={p.factor}
                        onChange={set('factor')}
                      />
                    </div>
                  </div>
                  <span className="sub" style={{ marginTop: 14 }}>
                    Filter preview
                  </span>
                  <pre className="json">
                    {filter ? JSON.stringify(filter, null, 1) : 'null (whole corpus)'}
                  </pre>
                </div>
              </div>
            </div>
          </details>

          <details
            className="panel"
            open={deepRequested || showDeep}
            onToggle={(e) => setShowDeep(e.currentTarget.open)}
          >
            <summary>
              Deepsearch <span className="tag">embedding pseudo-relevance feedback · no LLM</span>
            </summary>
            <div className="panelbody">
              <div className="toggleline">
                <label>
                  <input
                    type="checkbox"
                    id="deep-on"
                    checked={p.deep_on}
                    onChange={set('deep_on')}
                  />{' '}
                  Enable deepsearch
                </label>
                <span className="hint">
                  Take seed chunks → extract terms → embed follow-up queries → 3-way RRF fusion →
                  sibling repair
                </span>
              </div>
              <div className="grid2">
                <div className="filterrow" style={{ marginTop: 0 }}>
                  <div className="field">
                    <label htmlFor="deep-seedk">seed-k</label>
                    <input
                      type="text"
                      className="mini tiny"
                      id="deep-seedk"
                      value={p.deep_seedk}
                      onChange={set('deep_seedk')}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="deep-minscore">min-score</label>
                    <input
                      type="text"
                      className="mini tiny"
                      id="deep-minscore"
                      value={p.deep_minscore}
                      onChange={set('deep_minscore')}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="deep-neighbors">neighbors</label>
                    <input
                      type="text"
                      className="mini tiny"
                      id="deep-neighbors"
                      value={p.deep_neighbors}
                      onChange={set('deep_neighbors')}
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="deep-mode">expansion</label>
                  <select
                    className="mini"
                    id="deep-mode"
                    value={p.deep_mode}
                    onChange={set('deep_mode')}
                  >
                    <option value="titles">titles (metadata terms)</option>
                    <option value="snippets">snippets (+ leading body)</option>
                  </select>
                </div>
              </div>
              {deepRequested ? (
                <>
                  <span className="sub">Expansion trace</span>
                  <DeepTrace deep={result.deep} query={p.q} />
                </>
              ) : null}
            </div>
          </details>
        </form>

        <div id="scope-slot" />
      </div>
    </section>
  );
}

function Slider({ label, value, onChange }) {
  return (
    <div className="slider">
      <div className="lbl">
        <span>{label}</span>
        <b>{Number(value).toFixed(2)}</b>
      </div>
      <input
        type="range"
        min="0"
        max="1"
        step="0.05"
        value={value}
        onChange={onChange}
        aria-label={label}
      />
    </div>
  );
}

export function buildFilter(p) {
  const conds = [];
  for (const [k, field] of [
    ['f_org', 'org'],
    ['f_system', 'system'],
    ['f_doc', 'doc'],
    ['f_class', 'class'],
    ['f_kind', 'kind'],
  ]) {
    const v = String(p[k] || '').trim();
    if (v) conds.push({ field, operator: '=', value: v });
  }
  if (!conds.length) return null;
  return conds.length === 1 ? conds[0] : { operator: 'AND', conditions: conds };
}

// The request body the console sends. Mirrors the /search whitelist exactly.
export function buildRequest(p) {
  const body = {
    q: p.q.trim(),
    limit: Math.max(1, Math.min(100, parseInt(p.limit, 10) || 8)),
    debug: p.debug,
  };
  const filter = buildFilter(p);
  if (filter) body.filter = filter;
  const channels = { text: p.ch_text, vector: p.ch_vector };
  if (!channels.text || !channels.vector) body.channels = channels;
  if (p.rerank_off) body.rerank = false;
  if (Number(p.wt) !== 0.5 || Number(p.wv) !== 0.5)
    body.weights = { text: Number(p.wt), vector: Number(p.wv) };
  if (Number(p.lambda) !== 0.7) body['mmr-lambda'] = Number(p.lambda);
  if (parseInt(p.rrf, 10) && parseInt(p.rrf, 10) !== 60) body['rrf-k'] = parseInt(p.rrf, 10);
  if (parseInt(p.factor, 10) && parseInt(p.factor, 10) !== 10)
    body['candidate-factor'] = parseInt(p.factor, 10);
  if (p.deep_on) {
    const deep = {};
    if (parseInt(p.deep_seedk, 10) && parseInt(p.deep_seedk, 10) !== 8)
      deep['seed-k'] = parseInt(p.deep_seedk, 10);
    if (!Number.isNaN(parseFloat(p.deep_minscore)) && parseFloat(p.deep_minscore) !== 0.35)
      deep['seed-min-score'] = parseFloat(p.deep_minscore);
    if (p.deep_mode !== 'titles') deep.expansion = p.deep_mode;
    if (!Number.isNaN(parseInt(p.deep_neighbors, 10)) && parseInt(p.deep_neighbors, 10) !== 1)
      deep.neighbors = parseInt(p.deep_neighbors, 10);
    body.deep = Object.keys(deep).length ? deep : true;
  }
  return body;
}

export { EXAMPLES };
