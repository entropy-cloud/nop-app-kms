// src/components/capability-panel.jsx — additive M6-WI19 capability projection view.
//
// Renders the 12 closed `capability-catalog-mcp-v1` rows (id, rpc, mcpTool, cli,
// responseSchema, direction, epistemic, args), reads the service capability
// document from `/v1/capabilities` (and `/openapi.json` as the canonical
// operation projection), and supports a read-only replay via the three-key
// `{schema,runId,data}` envelope. No existing view is modified.

import { useCallback, useEffect, useState } from 'react';
import { jfetch, rpc } from '../api.js';

export const CAPABILITY_ROWS = Object.freeze([
  { id: 'capability_denominator', rpc: 'NopKmsAnalysisApi__CapabilityDenominator', cli: 'node tools/analysis-denominator.mjs', responseSchema: 'analysis-denominator-v1', direction: 'in', epistemic: 'measured', args: ['root', 'erp', 'json'] },
  { id: 'capability_coverage', rpc: 'NopKmsAnalysisApi__CapabilityCoverage', cli: 'node tools/check-coverage.mjs --gate-status', responseSchema: 'coverage-check-v1', direction: 'in', epistemic: 'measured', args: ['denominator', 'root', 'erp', 'offline'] },
  { id: 'semantic_validate', rpc: 'NopKmsAnalysisApi__SemanticValidate', cli: 'node tools/semantic-core/cli.mjs validate', responseSchema: 'semantic-validation-v1', direction: 'both', epistemic: 'proved', args: ['input'] },
  { id: 'semantic_prove', rpc: 'NopKmsAnalysisApi__SemanticProve', cli: 'node tools/semantic-core/cli.mjs prove', responseSchema: 'semantic-verdict-v1', direction: 'both', epistemic: 'proved', args: ['input', 'engine'] },
  { id: 'semantic_analyze_change', rpc: 'NopKmsAnalysisApi__SemanticAnalyzeChange', cli: 'node tools/semantic-core/cli.mjs analyze-change', responseSchema: 'semantic-analysis-v1', direction: 'both', epistemic: 'proved', args: ['input'] },
  { id: 'field_certificate', rpc: 'NopKmsAnalysisApi__FieldCertificate', cli: 'node tools/field-observability/cli.mjs certify', responseSchema: 'field-certificate-bundle-v1', direction: 'both', epistemic: 'measured', args: ['input'] },
  { id: 'field_channel_negation', rpc: 'NopKmsAnalysisApi__FieldChannelNegation', cli: 'node tools/field-observability/cli.mjs sweep', responseSchema: 'field-channel-report-v1', direction: 'in', epistemic: 'measured', args: ['input'] },
  { id: 'runtime_differential', rpc: 'NopKmsAnalysisApi__RuntimeDifferential', cli: 'node tools/fsm-lib/runtime-differential-cli.mjs step-diff', responseSchema: 'runtime-step-diff-v1', direction: 'both', epistemic: 'proved', args: ['trace'] },
  { id: 'quantity_obligations', rpc: 'NopKmsAnalysisApi__QuantityObligations', cli: 'node tools/quantity-obligations.mjs', responseSchema: 'obligation-verdict-v1', direction: 'both', epistemic: 'proved', args: ['input'] },
  { id: 'derived_family', rpc: 'NopKmsAnalysisApi__DerivedFamily', cli: 'node tools/derived-family.mjs', responseSchema: 'derived-family-model-v1', direction: 'in', epistemic: 'heuristic', args: ['model', 'shadows', 'layouts', 'change', 'graph'] },
  { id: 'unified_change_plan', rpc: 'NopKmsAnalysisApi__UnifiedChangePlan', cli: 'node tools/unified-change-plan.mjs', responseSchema: 'unified-change-plan-v1', direction: 'both', epistemic: 'heuristic', args: ['pattern', 'entity', 'action', 'key', 'field', 'derived'] },
  { id: 'draft_validate', rpc: 'NopKmsAnalysisApi__DraftValidate', cli: 'node tools/validate-draft.mjs', responseSchema: 'draft-gate-v1', direction: 'both', epistemic: 'judged', args: ['input'] },
]);

function errMsg(e) {
  return e?.msg || e?.message || String(e);
}

export default function CapabilityPanel() {
  const [capabilities, setCapabilities] = useState(null);
  const [openapiPaths, setOpenapiPaths] = useState([]);
  const [selected, setSelected] = useState(CAPABILITY_ROWS[0].id);
  const [argsText, setArgsText] = useState('{}');
  const [replay, setReplay] = useState(null);
  const [phase, setPhase] = useState('idle');
  const [error, setError] = useState(null);

  useEffect(() => {
    jfetch('/v1/capabilities')
      .then(setCapabilities)
      .catch(() => setCapabilities(null));
    jfetch('/openapi.json')
      .then((doc) =>
        setOpenapiPaths(
          Object.keys(doc?.paths || {}).filter((p) => p.startsWith('/r/NopKmsAnalysisApi__')),
        ),
      )
      .catch(() => setOpenapiPaths([]));
  }, []);

  const row = CAPABILITY_ROWS.find((r) => r.id === selected) || CAPABILITY_ROWS[0];
  const listed = capabilities?.endpoints?.some((e) => e.path === `/r/${row.rpc}`);
  const inOpenapi = openapiPaths.includes(`/r/${row.rpc}`);

  const runReplay = useCallback(async () => {
    setPhase('loading');
    setError(null);
    setReplay(null);
    let args;
    try {
      args = JSON.parse(String(argsText || '{}'));
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('expected object');
    } catch (e) {
      setPhase('error');
      setError(`参数 JSON 解析失败：${errMsg(e)}`);
      return;
    }
    try {
      const data = await rpc(row.rpc, args);
      setReplay(data);
      setPhase('ready');
    } catch (e) {
      setError(errMsg(e));
      setPhase('error');
    }
  }, [row.rpc, argsText]);

  return (
    <div className="trace-board">
      <section className="card">
        <div className="cardhead">
          <h2>全能力只读投影</h2>
          <div className="spacer" />
          <span className="faint" style={{ font: '11px var(--mono)' }}>
            capability-catalog-mcp-v1 · 12 rows · {openapiPaths.length}/12 canonical
          </span>
        </div>
        <p className="faint" style={{ margin: '0 0 12px' }}>
          目录为 canonical /r/NopKmsAnalysisApi__*、MCP 只读工具与控制台视图的唯一事实面；报告固定三键
          <code>{'{schema, runId, data}'}</code>，不改类别与封闭报告键。方向/认识论逐边呈现，不伪装。
        </p>
        <table className="matrix-table">
          <thead>
            <tr>
              <th>id / mcpTool</th>
              <th>canonical rpc</th>
              <th>direction</th>
              <th>epistemic</th>
              <th>responseSchema</th>
              <th>cli / args</th>
            </tr>
          </thead>
          <tbody>
            {CAPABILITY_ROWS.map((r) => (
              <tr
                key={r.id}
                onClick={() => {
                  setSelected(r.id);
                  setReplay(null);
                  setPhase('idle');
                  setError(null);
                }}
                style={{ cursor: 'pointer', background: r.id === selected ? 'var(--soft)' : undefined }}
              >
                <td style={{ font: '11px var(--mono)' }}>{r.id}</td>
                <td style={{ font: '11px var(--mono)' }}>{r.rpc}</td>
                <td>{r.direction}</td>
                <td>{r.epistemic}</td>
                <td style={{ font: '11px var(--mono)' }}>{r.responseSchema}</td>
                <td style={{ font: '11px var(--mono)' }}>
                  {r.cli}
                  <div className="faint">args: {r.args.join(', ')}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card">
        <div className="cardhead">
          <h3>只读回放 · {row.id}</h3>
          <div className="spacer" />
          <span className="faint" style={{ font: '11px var(--mono)' }}>
            direction={row.direction} · epistemic={row.epistemic} · /v1/capabilities=
            {capabilities ? (listed ? 'listed' : 'unlisted') : 'unavailable'} · openapi=
            {inOpenapi ? 'listed' : 'unlisted'}
          </span>
        </div>
        <div className="form-row">
          <label htmlFor="cap-args">封闭参数 JSON</label>
          <input
            id="cap-args"
            value={argsText}
            onChange={(e) => setArgsText(e.target.value)}
            style={{ font: '12px var(--mono)', flex: 1 }}
          />
          <button type="button" className="btn primary sm" onClick={runReplay} disabled={phase === 'loading'}>
            回放
          </button>
        </div>
        {error ? <div className="state-card error" role="alert">{error}</div> : null}
        {replay ? (
          <div className="faint" style={{ font: '11px var(--mono)', marginTop: 10 }}>
            最近一次只读回放：schema={String(replay.schema)} · runId={String(replay.runId)} ·
            keys={Object.keys(replay).join(',')}
            {replay.data?.strictGate ? ` · strictGate=${String(replay.data.strictGate)}` : ''}
            <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 280, overflow: 'auto' }}>
              {JSON.stringify(replay.data, null, 2)}
            </pre>
          </div>
        ) : phase === 'loading' ? (
          <p className="faint">正在只读回放…</p>
        ) : null}
      </section>
    </div>
  );
}
