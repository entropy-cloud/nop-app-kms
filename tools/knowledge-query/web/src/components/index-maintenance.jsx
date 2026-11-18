// src/components/index-maintenance.jsx — the console's one write surface.
//
// Design §9.3 declared the console read-only; this is the deliberate exception, with the
// guards that make it safe: explicit confirm, single flight (409), an async child process
// the page polls, a bounded log tail, cancel, and an automatic reload of the store and the
// in-process vector map on success.

import { useState, useCallback, useEffect, useRef } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { jfetch } from '../api.js';

export default function IndexMaintenance({ onDone }) {
  const [job, setJob] = useState(null);
  const [lines, setLines] = useState([]);
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);
  const seq = useRef(0);
  const nextLine = (text) => ({ id: (seq.current += 1), text });

  const poll = useCallback(async () => {
    try {
      const g = await jfetch('/admin/reindex?tail=400');
      setJob(g);
      setLines((g.lines || []).map(nextLine));
      if (g.status !== 'running') {
        if (timer.current) clearInterval(timer.current);
        timer.current = null;
        setBusy(false);
        onDone?.();
      }
    } catch (e) {
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
      setBusy(false);
      setLines((l) => [...l, nextLine(`> status poll failed: ${e.message}`)]);
    }
  }, [onDone]);

  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
    },
    [],
  );

  async function start(force) {
    if (
      force &&
      !window.confirm('A full rebuild rebuilds the entire index (tens of minutes). Continue?')
    )
      return;
    setBusy(true);
    setLines([nextLine(`> starting ${force ? 'full rebuild' : 'incremental rebuild'}…`)]);
    try {
      const r = await jfetch('/admin/reindex', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true, force }),
      });
      setJob(r);
      if (timer.current) clearInterval(timer.current);
      timer.current = setInterval(poll, 1200);
    } catch (e) {
      setBusy(false);
      setLines([nextLine(`> start failed: ${e.message}`)]);
    }
  }

  async function cancel() {
    try {
      await jfetch('/admin/reindex', { method: 'DELETE' });
      setLines((l) => [...l, nextLine('> cancel requested')]);
    } catch (e) {
      setLines((l) => [...l, nextLine(`> cancel failed: ${e.message}`)]);
    }
  }

  const running = busy || job?.status === 'running';

  return (
    <section className="card">
      <div className="cardhead">
        <h2>Index maintenance</h2>
        <div className="spacer" />
        <span
          className={`pill ${running ? 'busy' : job?.status === 'done' ? 'ok' : job?.status === 'failed' ? 'bad' : ''}`}
        >
          {job?.status || 'idle'}
        </span>
      </div>
      <div className="cardbody">
        <div className="admin">
          <div className="row">
            <button
              className="btn primary"
              type="button"
              onClick={() => start(false)}
              disabled={running}
            >
              Incremental rebuild
            </button>
            <button
              className="btn danger"
              type="button"
              onClick={() => start(true)}
              disabled={running}
            >
              Full rebuild (--force)
            </button>
            <button className="btn" type="button" onClick={cancel} disabled={!running}>
              Cancel
            </button>
          </div>
          <div className="hint">
            <b>Incremental</b>: scans analyzed/ and indexes documents that are new or changed
            (content-hash driven, unchanged chapters cost nothing).
            <br />
            <b>Full rebuild</b>: temp database + atomic swap, tens of minutes, and the service
            reloads its store and vectors on success.
            <br />
            The rebuild runs in a child process; the page polls progress and the service never
            blocks. On success the store and in-process vectors are reloaded automatically — no
            restart needed.
          </div>
          {lines.length ? (
            <pre className="logbox">
              {lines.map((line) => (
                <span
                  key={line.id}
                  className={
                    /error|failed/i.test(line.text)
                      ? 'err'
                      : /done|complete|rebuilt/i.test(line.text)
                        ? 'ok'
                        : ''
                  }
                >
                  {line.text}
                  {'\n'}
                </span>
              ))}
            </pre>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export function RebuildButton({ onRebuild, busy }) {
  return (
    <button
      className="btn primary"
      type="button"
      onClick={() => onRebuild(false)}
      disabled={busy}
      title="Rebuild the index (incremental)"
    >
      <RefreshCw size={14} strokeWidth={2.2} aria-hidden /> Rebuild index
    </button>
  );
}

export { Trash2 };
