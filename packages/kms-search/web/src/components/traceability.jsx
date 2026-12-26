// src/components/traceability.jsx — WI10 console traceability views.
//
// Three views over the WI8 honest envelopes (`/v1/traceability/*`):
//   requirement map — three-point linkage requirement → anchor symbol → verifying test
//   coverage matrix — one row per requirement, real-leg yes/no cells + per-kind counts
//   gap board       — one column per WI7 closed gap kind
//
// Honest-envelope discipline (design §5 + roadmap Cross-Cutting): an absent store renders
// an explicit empty state and disables the tabs; request errors surface the server's msg
// verbatim; coverage booleans are real-leg yes/no, never a coverage claim; every anchor
// carries its fingerprint state, and `absent` is always visible.

import { useState, useEffect, useCallback } from 'react';
import { jfetch } from '../api.js';

// Decision (open): the nop-code workbench URL is NOT delivered yet (external workbench,
// WI15-era seam), so this base is a documented placeholder that 404s until then.
// Swap procedure: replace the value of this one constant with the published workbench
// base URL when the seam lands — `workbenchUrl` builds `<base>/symbol/<ref>` and already
// emits the fingerprint query param for non-absent states, so no other code changes.
// Alternatives rejected at plan time: embedding an iframe (design §5 says link, not
// replicate) and per-call config plumbing (premature for an undelivered target).
export const WORKBENCH_URL_BASE = 'https://nop-code.example.invalid/workbench';

// The WI7 closed gap-kind union — the gap board renders exactly these columns.
export const GAP_KINDS = ['unimplemented', 'untested', 'unresolved-link', 'degraded-anchor'];

// The one reader for the per-requirement gap report: the coverage matrix and the gap
// board consume the SAME response (one fetch per report — switching between those tabs
// never re-requests). `kind` drives the server-side `?kind=` filter.
export function fetchGapsReport(kind) {
  const suffix = kind ? `?kind=${encodeURIComponent(kind)}` : '';
  return jfetch(`/v1/traceability/gaps${suffix}`);
}

// The one reader for a single requirement's chain envelope. An unknown id is the WI8
// single 404; the caller renders the error msg inline, never a fabricated chain.
export function fetchRequirement(id) {
  return jfetch(`/v1/traceability/requirement/${encodeURIComponent(id)}`);
}

// nop-code deep link. In the shipped absent state NO fingerprint param is emitted —
// fingerprint deep-linking activates only when the live fingerprint seam lands (design
// §5: KMS links to the external workbench, it does not replicate the code-graph UI).
export function workbenchUrl(ref, fingerprintState) {
  let url = `${WORKBENCH_URL_BASE}/symbol/${encodeURIComponent(String(ref))}`;
  if (fingerprintState !== 'absent') {
    url += `?fingerprint=${encodeURIComponent(String(fingerprintState))}`;
  }
  return url;
}

const yesNo = (b) => (b ? 'yes' : 'no');
const errText = (e) => e?.msg || e?.message || String(e);

/** Every code-symbol anchor renders through `workbenchUrl`, carrying the fingerprint
 *  badge: in shipped mode that is always `absent-fingerprint`. */
function AnchorLink({ anchorRef, fingerprintState }) {
  const absent = fingerprintState === 'absent';
  return (
    <span className="trace-anchor">
      <a
        href={workbenchUrl(anchorRef, fingerprintState)}
        target="_blank"
        rel="noreferrer"
        title={
          absent
            ? 'external nop-code workbench — fingerprint deep-linking inactive: fingerprint absent'
            : 'external nop-code workbench'
        }
      >
        {anchorRef}
      </a>
      {absent ? <span className="badge-absent">absent-fingerprint</span> : null}
    </span>
  );
}

/** Requirement map: requirement → implementation symbol anchor → verifying test result,
 *  grouped by leg, each leg showing resolved state. Unknown id renders the 404 msg. */
function RequirementMapView() {
  const [id, setId] = useState('');
  const [state, setState] = useState({ phase: 'idle' });

  const load = useCallback(async (reqId) => {
    setState({ phase: 'loading' });
    try {
      const data = await fetchRequirement(reqId);
      setState({ phase: 'ready', data });
    } catch (e) {
      setState({ phase: 'error', error: e });
    }
  }, []);

  const data = state.phase === 'ready' ? state.data : null;
  // Degraded-anchor honesty: `implemented: yes` may rest on an anchor resolved in
  // absent-fingerprint mode — say so wherever the boolean is shown.
  const degradedImplemented =
    data && data.coverage.implemented && data.fingerprintState === 'absent';

  return (
    <div className="trace-map">
      <div className="trace-mapbar">
        <input
          type="text"
          className="mini wide"
          placeholder="requirement id"
          value={id}
          onChange={(e) => setId(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && id.trim()) load(id.trim());
          }}
        />
        <button
          className="btn sm"
          type="button"
          disabled={!id.trim() || state.phase === 'loading'}
          onClick={() => load(id.trim())}
        >
          Map requirement
        </button>
        <span className="faint" style={{ font: '11px var(--mono)' }}>
          requirement → anchor → test-result
        </span>
      </div>

      {state.phase === 'loading' ? <div className="faint">Loading…</div> : null}
      {state.phase === 'error' ? (
        <div className="status-err" role="alert">
          {errText(state.error)}
        </div>
      ) : null}

      {data ? (
        <div className="trace-mapbody">
          <div className="resultmeta">
            <span className="chip">
              requirement <b>{data.requirementId}</b>
            </span>
            <span className="chip">
              implemented: <b>{yesNo(data.coverage.implemented)}</b>
            </span>
            <span className="chip">
              verified: <b>{yesNo(data.coverage.verified)}</b>
            </span>
            <span className="chip">
              fingerprintState: <b>{data.fingerprintState}</b>
            </span>
            {degradedImplemented ? (
              <span className="trace-absent-note">
                implemented: yes includes degraded anchors — fingerprint absent, provenance
                unverified
              </span>
            ) : null}
          </div>

          {data.chain.length ? (
            <div className="trace-legs">
              {data.chain.map((leg) => (
                <div className="trace-leg" key={`${leg.leg}-${leg.direction}-${leg.to}`}>
                  <div className="trace-leghead">
                    <b>{leg.leg}</b>
                    <span className="faint"> {leg.direction}</span>
                    <span className={leg.resolved ? 'trace-ok' : 'trace-bad'}>
                      resolved: {yesNo(leg.resolved)}
                    </span>
                  </div>
                  {leg.anchor ? (
                    <AnchorLink
                      anchorRef={leg.anchor.ref}
                      fingerprintState={leg.anchor.fingerprintState}
                    />
                  ) : (
                    <span className="trace-target">{leg.to}</span>
                  )}
                  {leg.evidence ? <div className="trace-evidence">{leg.evidence}</div> : null}
                </div>
              ))}
            </div>
          ) : (
            <div className="faint">No chain legs recorded for this requirement.</div>
          )}

          {data.gaps.length ? (
            <div className="trace-gaps">
              <span className="sub">Gaps</span>
              {data.gaps.map((g) => (
                <div className="trace-gap" key={`${g.kind}-${g.leg}-${g.expectedTarget ?? ''}`}>
                  <span className="chip d">{g.kind}</span>
                  <span className="trace-gapreason">
                    {g.reason}
                    {g.expectedTarget ? ` (expected: ${g.expectedTarget})` : ''}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {state.phase === 'idle' ? (
        <div className="faint" style={{ marginTop: 8 }}>
          Enter a requirement id to render its three-point linkage. The linkage shows real chain
          legs only; missing legs appear as gaps, never as assumed coverage.
        </div>
      ) : null}
    </div>
  );
}

/** Coverage matrix: one row per requirement from the shared gaps report; cells are
 *  yes/no derived from real legs only. The kind filter re-requests with `?kind=`. */
function CoverageMatrixView({ report, kind, onKind }) {
  return (
    <div>
      <div className="trace-mapbar">
        <label className="field">
          <span className="faint">gap kind filter</span>
          <select className="mini" value={kind} onChange={(e) => onKind(e.target.value)}>
            <option value="">all kinds</option>
            {GAP_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
        <span className="faint" style={{ font: '11px var(--mono)' }}>
          {report.total} requirement{report.total === 1 ? '' : 's'}
        </span>
      </div>
      <div className="scroll">
        <table className="data">
          <thead>
            <tr>
              <th>requirement</th>
              <th>implemented</th>
              <th>verified</th>
              {GAP_KINDS.map((k) => (
                <th key={k}>{k}</th>
              ))}
              <th>fingerprintState</th>
            </tr>
          </thead>
          <tbody>
            {report.requirements.map((r) => (
              <tr key={r.requirementId}>
                <td className="mono">{r.requirementId}</td>
                <td className="mono">{yesNo(r.coverage.implemented)}</td>
                <td className="mono">{yesNo(r.coverage.verified)}</td>
                {GAP_KINDS.map((k) => (
                  <td className="mono" key={k}>
                    {r.gaps.filter((g) => g.kind === k).length || ''}
                  </td>
                ))}
                <td className="mono">
                  {r.fingerprintState}
                  {r.coverage.implemented && r.fingerprintState === 'absent' ? (
                    <span className="badge-absent">absent-fingerprint</span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Gap board: exactly the four WI7 kinds as columns, cards from the same shared report
 *  the matrix uses. An empty column is the honest "none of this kind", not hidden state. */
function GapBoardView({ report }) {
  return (
    <div className="trace-board">
      {GAP_KINDS.map((k) => {
        const cards = report.requirements.flatMap((r) =>
          r.gaps
            .filter((g) => g.kind === k)
            .map((g) => ({ requirementId: r.requirementId, gap: g })),
        );
        return (
          <div className="trace-col" key={k}>
            <h4>
              {k} <span className="faint">({cards.length})</span>
            </h4>
            {cards.length ? (
              cards.map((c) => (
                <div
                  className="trace-card"
                  key={`${c.requirementId}-${c.gap.kind}-${c.gap.leg ?? ''}-${c.gap.expectedTarget ?? ''}`}
                >
                  <div className="trace-cardreq">{c.requirementId}</div>
                  <div className="trace-cardreason">
                    {c.gap.reason}
                    {c.gap.expectedTarget ? (
                      <div className="faint">expected: {c.gap.expectedTarget}</div>
                    ) : null}
                  </div>
                </div>
              ))
            ) : (
              <div className="faint">no gaps of this kind</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Container: tab state + the shared report fetch + loading / error / empty states.
 *  `id="traceability"` is the stable DOM hook the test suite asserts on. */
export default function TraceabilityViews() {
  const [tab, setTab] = useState('map');
  const [kind, setKind] = useState('');
  const [report, setReport] = useState(null);
  const [phase, setPhase] = useState('loading');
  const [error, setError] = useState(null);

  const load = useCallback(async (k) => {
    setPhase('loading');
    setError(null);
    try {
      const r = await fetchGapsReport(k);
      setReport(r);
      setPhase('ready');
    } catch (e) {
      setError(e);
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    // deferred like the other mount fetches in main.jsx: the report loads once and is
    // shared by the matrix and the board
    const id = setTimeout(load, 0);
    return () => clearTimeout(id);
  }, [load]);

  const pickKind = useCallback(
    (k) => {
      setKind(k);
      load(k);
    },
    [load],
  );

  const noData = phase === 'ready' && report.total === 0 && !kind;
  const tabsDisabled = phase !== 'ready' || noData;

  return (
    <section className="card" id="traceability">
      <div className="cardhead">
        <h2>Traceability</h2>
        <div className="spacer" />
        <span className="faint" style={{ font: '10px var(--mono)' }}>
          WI8 honest envelopes
        </span>
      </div>
      <div className="cardbody">
        {phase === 'loading' ? <div className="faint">Loading traceability report…</div> : null}
        {phase === 'error' ? (
          <div className="status-err" role="alert">
            {errText(error)}
          </div>
        ) : null}

        {noData ? (
          <div className="empty">
            <div style={{ fontSize: 14, color: 'var(--text-2)', marginBottom: 6 }}>
              no knowledge-object data — nothing ingested yet
            </div>
            <div style={{ maxWidth: 520, margin: '0 auto' }}>
              The knowledge-object store has no requirement objects, so there is no linkage,
              coverage grid or gap set to render. Ingest knowledge objects first; this view never
              fabricates a grid from an empty store.
            </div>
          </div>
        ) : null}

        {phase === 'ready' && !noData ? (
          <>
            <div className="trace-tabs">
              {[
                ['map', 'Requirement map'],
                ['matrix', 'Coverage matrix'],
                ['board', 'Gap board'],
              ].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`btn sm${tab === key ? ' primary' : ''}`}
                  disabled={tabsDisabled}
                  onClick={() => setTab(key)}
                >
                  {label}
                </button>
              ))}
              {kind ? (
                <span className="chip a">
                  filter: <b>{kind}</b>
                </span>
              ) : null}
            </div>
            {tab === 'map' ? <RequirementMapView /> : null}
            {tab === 'matrix' ? (
              <CoverageMatrixView report={report} kind={kind} onKind={pickKind} />
            ) : null}
            {tab === 'board' ? <GapBoardView report={report} /> : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
