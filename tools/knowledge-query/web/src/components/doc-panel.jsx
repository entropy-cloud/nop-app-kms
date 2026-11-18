// src/components/doc-panel.jsx — document structure (breadcrumb up-drill).
//
// Opens above the result list, because that is where the operator is looking when they
// click a breadcrumb; opening below the results makes a working link look dead.

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { jfetch, activate } from '../api.js';
import MarkdownViewer from './markdown-viewer.jsx';

export default function DocPanel({ doc, onClose, onViewChunks, chapterCache, onLoadChapter }) {
  const [state, setState] = useState({ doc: null, loading: true, error: null, data: null });

  useEffect(() => {
    if (!doc) return;
    let alive = true;
    jfetch(`/doc-structure?doc=${encodeURIComponent(doc)}`)
      .then((data) => {
        if (alive) setState({ doc, loading: false, error: null, data });
      })
      .catch((e) => {
        if (alive) setState({ doc, loading: false, error: e.message, data: null });
      });
    return () => {
      alive = false;
    };
  }, [doc]);

  if (!doc) return null;

  const view = state.doc === doc ? state : { loading: true, error: null, data: null };

  return (
    <section className="card" id="doc-panel">
      <div className="cardhead">
        <h2>Document structure</h2>
        <div className="spacer" />
        <button className="linkish" type="button" onClick={onClose}>
          <X size={13} aria-hidden /> Close
        </button>
      </div>
      <div className="cardbody">
        {view.error ? <div className="status-err">Load failed: {view.error}</div> : null}
        {view.loading ? <div className="muted">Loading {doc} …</div> : null}
        {view.data ? (
          <>
            <div
              className="meta"
              style={{ color: view.data.indexed ? 'var(--muted)' : 'var(--warn)' }}
            >
              <span>{view.data.doc}</span>
              <span>class {view.data.class ?? '?'}</span>
              <span>{view.data.chapter_count} chapters</span>
              <span>{view.data.indexed ? 'indexed' : 'not indexed (index lags corpus)'}</span>
            </div>
            <div className="scroll">
              <table className="data">
                <thead>
                  <tr>
                    {['Chapter', 'Title / summary', 'Pages', 'Chunks'].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {/* the rows and their tbody are both built here, so the table can never
                      render a header with no body — that was a real bug */}
                  {view.data.chapters.map((ch) => (
                    <tr key={ch.file}>
                      <td className="mono">{ch.file}</td>
                      <td>
                        <ChapterCell
                          data={view.data}
                          ch={ch}
                          cache={chapterCache}
                          onLoad={onLoadChapter}
                        />
                      </td>
                      <td className="mono">{(ch.pages || []).join('-') || '—'}</td>
                      <td className="mono">
                        {view.data.indexed
                          ? `${ch.chunks ?? 0}${ch.image_text_chunks ? ` + ${ch.image_text_chunks} img` : ''}`
                          : '—'}
                      </td>
                      <td>
                        <button
                          className="linkish"
                          type="button"
                          onClick={() => onViewChunks(view.data.doc, ch.file)}
                        >
                          View chunks
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}

function ChapterCell({ data, ch, cache, onLoad }) {
  const [open, setOpen] = useState(false);
  const cached = cache.get(data.doc + '\u0000' + ch.file);

  useEffect(() => {
    if (open && !cached) onLoad(data.doc, ch.file);
  }, [open, cached, data.doc, ch.file, onLoad]);

  return (
    <>
      <span
        className="ch"
        role="button"
        tabIndex={0}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={activate(() => setOpen((v) => !v))}
        title={open ? 'collapse this chapter' : 'expand this chapter'}
      >
        {ch.title || ch.file}
      </span>
      {ch.summary ? (
        <div className="muted" style={{ fontSize: 11 }}>
          {ch.summary.length > 110 ? `${ch.summary.slice(0, 110)}…` : ch.summary}
        </div>
      ) : null}
      {open ? (
        <MarkdownViewer
          text={cached?.text || ''}
          fileName={ch.file}
          loaded={Boolean(cached)}
          onRequest={() => onLoad(data.doc, ch.file)}
        />
      ) : null}
    </>
  );
}
