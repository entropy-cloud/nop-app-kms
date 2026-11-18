// src/components/status-bar.jsx — header: service/vector pills, theme toggle, rebuild.

import { Moon, Sun, RefreshCw } from 'lucide-react';

export default function StatusBar({
  healthOk,
  uptimeMs,
  vectors,
  vectorsMissing,
  dark,
  onToggleTheme,
  onRebuild,
  rebuilding,
}) {
  return (
    <header>
      <div className="brand">
        <h1>knowledge-query</h1>
        <span className="sub">Retrieval console</span>
      </div>
      <div className="spacer" />
      <span className={`pill ${healthOk ? 'ok' : 'bad'}`}>
        <span className="dot" />
        {healthOk ? `up ${uptimeMs}` : 'unreachable'}
      </span>
      <span className={`pill ${vectorsMissing ? 'warn' : 'ok'}`}>
        vectors {vectors}
        {vectorsMissing ? ` · ${vectorsMissing} missing` : ''}
      </span>
      <button
        className="btn icon"
        type="button"
        onClick={onToggleTheme}
        title="Switch between the light and dark palette"
      >
        {dark ? (
          <Sun size={14} strokeWidth={2.2} aria-hidden />
        ) : (
          <Moon size={14} strokeWidth={2.2} aria-hidden />
        )}
        {dark ? 'Light' : 'Dark'}
      </button>
      <button
        className="btn primary"
        type="button"
        onClick={onRebuild}
        disabled={rebuilding}
        title="Rebuild the index (incremental)"
      >
        <RefreshCw size={14} strokeWidth={2.2} aria-hidden /> Rebuild index
      </button>
    </header>
  );
}
