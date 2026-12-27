// src/components/field-impact.jsx — additive M3-WI8 field-level impact view.
//
// Calls the canonical /r/NopKmsSearchApi__fieldImpact operation through the single
// console AJAX adapter (rpc in ../api.js). Renders the deterministic field-impact-v1
// envelope honestly: per-candidate direction (in|out), via, provenance and epistemic
// (measured|heuristic), exact-contract write candidates, view-col/dict read-only
// targets, and NONE as a legal empty set with denominator + channelEvidence.
// No existing view is modified by this component.

import { useCallback, useState } from 'react';
import { AlertTriangle, Loader2, Search, ShieldCheck, ShieldAlert, Inbox } from 'lucide-react';
import { rpc } from '../api.js';

const DEFAULT_FIELD = 'orm-field:app.erp.sal.dao.entity.ErpSalOrder.docStatus';

function errMsg(e) {
  return e?.msg || e?.message || String(e);
}

export default function FieldImpactView() {
  const [field, setField] = useState(DEFAULT_FIELD);
  const [contractText, setContractText] = useState('');
  const [includeHeuristic, setIncludeHeuristic] = useState(false);
  const [phase, setPhase] = useState('idle');
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);

  const run = useCallback(
    async (event) => {
      if (event) event.preventDefault();
      const clean = String(field || '').trim();
      if (!clean) return;
      setPhase('loading');
      setError(null);
      setReport(null);
      const params = { field: clean, includeHeuristic };
      const raw = String(contractText || '').trim();
      if (raw) {
        try {
          params.contract = JSON.parse(raw);
        } catch (e) {
          setPhase('error');
          setError(`契约 JSON 解析失败：${errMsg(e)}`);
          return;
        }
      }
      try {
        const data = await rpc('NopKmsSearchApi__fieldImpact', params);
        setReport(data);
        setPhase('ready');
      } catch (e) {
        setError(errMsg(e));
        setPhase('error');
      }
    },
    [field, contractText, includeHeuristic],
  );

  const summary = report?.summary;
  const write = report?.writeContract;

  return (
    <div className="trace-board">
      <section className="card">
        <div className="cardhead">
          <h2>字段级影响分析与写语义</h2>
          <div className="spacer" />
          <span className="faint" style={{ font: '11px var(--mono)' }}>
            field-impact-v1 · 统一工件图只读投影
          </span>
        </div>
        <form className="cardbody" onSubmit={run}>
          <label className="field">
            <span className="faint">ORM 字段节点 id</span>
            <input
              className="input"
              value={field}
              onChange={(e) => setField(e.target.value)}
              placeholder="orm-field:<Entity>.<prop>"
            />
          </label>
          <label className="field">
            <span className="faint">精确写操作契约（可选 JSON）</span>
            <textarea
              className="input mono"
              rows={3}
              value={contractText}
              onChange={(e) => setContractText(e.target.value)}
              placeholder='{"schema":"field-write-contract-v1","operation":"ErpSalOrder.update","targetField":"orm-field:...","match":"exact","domain":"erp.sal","actors":[]}'
            />
          </label>
          <div className="trace-mapbar">
            <label className="field">
              <input
                type="checkbox"
                checked={includeHeuristic}
                onChange={(e) => setIncludeHeuristic(e.target.checked)}
              />
              <span className="faint">包含启发式（name-match）边</span>
            </label>
            <button type="submit" className="btn primary sm" disabled={phase === 'loading'}>
              {phase === 'loading' ? (
                <Loader2 size={14} className="spin" aria-hidden />
              ) : (
                <Search size={14} aria-hidden />
              )}
              分析影响
            </button>
          </div>
        </form>
      </section>

      {phase === 'error' ? (
        <div className="state-card error" role="alert">
          <div className="state-icon">
            <AlertTriangle size={22} aria-hidden />
          </div>
          <h3>字段影响分析失败</h3>
          <p>{error}</p>
        </div>
      ) : null}

      {report ? (
        <>
          <section className="card">
            <div className="cardhead">
              <h3>摘要与分母</h3>
              <div className="spacer" />
              <span className="mono faint">{report.runId}</span>
            </div>
            <div className="cardbody resultmeta">
              <span className="chip">候选 {summary?.candidateCount ?? 0}</span>
              <span className="chip">启发式 {summary?.heuristicCount ?? 0}</span>
              <span className="chip">写候选 {summary?.writeCandidateCount ?? 0}</span>
              <span className="chip">可达节点 {summary?.reachableNodes ?? 0}</span>
              <span className="chip">
                分母 {summary?.denominatorNodes ?? 0} 节点 / {summary?.denominatorEdges ?? 0} 边
              </span>
              <span className="chip">NONE {summary?.none ? 'true' : 'false'}</span>
            </div>
            {summary?.none ? (
              <div className="cardbody faint">
                NONE 为合法空集；通道证据 {summary.channelEvidence?.surface} ·{' '}
                {summary.channelEvidence?.scope}。无命中不等于 absent/unused。
              </div>
            ) : null}
          </section>

          <section className="card">
            <div className="cardhead">
              <h3>写语义契约</h3>
              <div className="spacer" />
              <span className="faint">
                {write?.mode === 'exact-contract' ? (
                  <ShieldCheck size={14} aria-hidden />
                ) : (
                  <ShieldAlert size={14} aria-hidden />
                )}{' '}
                {write?.mode} · {write?.reason}
              </span>
            </div>
            <div className="cardbody">
              {write?.writeCandidates?.length ? (
                <ul>
                  {write.writeCandidates.map((w) => (
                    <li key={`${w.targetId}:${w.operation}`}>
                      <b>{w.action}</b> · <span className="mono">{w.operation}</span> →{' '}
                      <span className="mono">{w.targetId}</span>
                      {w.actors?.length ? (
                        <span className="faint"> · actors: {w.actors.join(', ')}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="faint">无精确操作契约命中；不推断写语义。</div>
              )}
              {write?.readOnlyTargets?.length ? (
                <div className="faint">
                  只读目标 {write.readOnlyTargets.length} 项（view-col / dict 恒 write:false）。
                </div>
              ) : null}
            </div>
          </section>

          <section className="card">
            <div className="cardhead">
              <h3>影响候选</h3>
              <div className="spacer" />
              <span className="faint">direction ∈ in|out · epistemic ∈ measured|heuristic</span>
            </div>
            {report.candidates?.length ? (
              <div className="scroll">
                <table className="data">
                  <thead>
                    <tr>
                      <th>目标</th>
                      <th>类型</th>
                      <th>跳数</th>
                      <th>方向</th>
                      <th>via</th>
                      <th>provenance</th>
                      <th>epistemic</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.candidates.map((c) => (
                      <tr key={`${c.targetKind}:${c.targetId}`}>
                        <td className="mono">{c.targetId}</td>
                        <td>{c.targetKind}</td>
                        <td>{c.hops}</td>
                        <td>{c.direction}</td>
                        <td className="mono">{(c.via || []).join(' → ')}</td>
                        <td>{c.provenance}</td>
                        <td>{c.epistemic}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty">
                <Inbox size={18} aria-hidden />
                <span>NONE · 合法空集（见上方分母与通道证据）</span>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
