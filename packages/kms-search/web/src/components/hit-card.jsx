// src/components/hit-card.jsx — one retrieval hit.
//
// Everything the payload carries is shown: score, the per-channel breakdown that produced
// it, the full provenance path, and the chapter itself in raw or rendered form.

import { useState, useCallback, useEffect } from 'react';
import { FolderTree } from 'lucide-react';
import { activate } from '../api.js';
import { highlight } from '../highlight.jsx';
import MarkdownViewer from './markdown-viewer.jsx';

const CHANNEL_LABEL = { text: 'text', seed: 'seed', expansion: 'expansion', neighbor: 'neighbor' };

function Breadcrumb({ doc, onFilter, onOpenDoc }) {
  const segs = String(doc).split('/');
  return (
    <div className="crumbs">
      {segs.map((seg, i) => (
        <span key={segs.slice(0, i + 1).join('/')}>
          {i ? <span className="sep"> / </span> : null}
          {i < segs.length - 1 ? (
            <a
              role="button"
              tabIndex={0}
              title={`filter by ${segs.slice(0, i + 1).join('/')}`}
              onClick={() => onFilter(i, seg)}
              onKeyDown={activate(() => onFilter(i, seg))}
            >
              {seg}
            </a>
          ) : (
            <a
              role="button"
              tabIndex={0}
              title="view document structure"
              onClick={() => onOpenDoc(doc)}
              onKeyDown={activate(() => onOpenDoc(doc))}
            >
              {seg}
            </a>
          )}
        </span>
      ))}
    </div>
  );
}

export default function HitCard({ hit, query, onFilter, onOpenDoc, chapterCache, onLoadChapter }) {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((v) => !v), []);

  const cached = chapterCache.get(hit.source.doc + '\u0000' + hit.source.chapter_file);

  // Opening the reader fetches the chapter; the console never asks the operator to hunt
  // for a second "load" affordance.
  useEffect(() => {
    if (open && !cached) onLoadChapter(hit.source.doc, hit.source.chapter_file);
  }, [open, cached, hit.source.doc, hit.source.chapter_file, onLoadChapter]);

  return (
    <div className="hit">
      <div className="head">
        <div className="title">{hit.title || hit.chapter_file}</div>
        <div className="scores">
          <div className="score">{hit.score.toFixed(4)}</div>
          {hit.debug?.fusion != null ? (
            <div className="fusion">f {hit.debug.fusion.toFixed(3)}</div>
          ) : null}
        </div>
      </div>

      <Breadcrumb doc={hit.doc} onFilter={onFilter} onOpenDoc={onOpenDoc} />
      <div className="crumbs">
        <span className="sep">›</span>
        <span>{hit.chapter_file}</span>
        <span className="sep">
          · {hit.class ?? '?'} · {hit.kind} · p.{(hit.pages || []).join('-')}
        </span>
        <a
          role="button"
          tabIndex={0}
          onClick={() => onOpenDoc(hit.doc)}
          onKeyDown={activate(() => onOpenDoc(hit.doc))}
          title="view document structure"
        >
          <FolderTree size={11} aria-hidden /> structure
        </a>
      </div>

      {Array.isArray(hit.breadcrumb) && hit.breadcrumb.length > 1 ? (
        <div className="crumbs">breadcrumb {hit.breadcrumb.join(' › ')}</div>
      ) : null}

      {hit.summary_snippet ? (
        <span className="snip">{highlight(`Summary: ${hit.summary_snippet}`, query)}</span>
      ) : null}
      {hit.text_snippet ? (
        <span className="snip">{highlight(`Match: ${hit.text_snippet}`, query)}</span>
      ) : null}

      {hit.debug?.channels ? (
        <div className="chans">
          {Object.entries(hit.debug.channels).map(([k, v]) => (
            <i key={k} className={k}>
              <b>{CHANNEL_LABEL[k] || k}</b> rank {v.rank}
            </i>
          ))}
          {hit.debug.mmr_kept ? <i>mmr kept</i> : null}
        </div>
      ) : null}

      <div className="provenance">
        {`provenance doc=${hit.source.doc} · file=${hit.source.chapter_file} · pages=[${hit.source.pages.join(',')}] · hash=${hit.source.text_hash}`}
      </div>

      {open ? (
        <MarkdownViewer
          text={cached?.text || ''}
          fileName={hit.source.chapter_file}
          loaded={Boolean(cached)}
          onRequest={() => onLoadChapter(hit.source.doc, hit.source.chapter_file)}
        />
      ) : null}

      <button className="linkish" type="button" onClick={toggle}>
        {open ? 'Close chapter' : 'Open chapter'}
      </button>
    </div>
  );
}
