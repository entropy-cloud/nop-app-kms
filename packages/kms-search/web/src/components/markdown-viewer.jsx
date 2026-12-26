// src/components/markdown-viewer.jsx — the chapter reader's two display modes.
//
// rendered: the markdown typeset as a page — tables, headings, code blocks
// raw:      the markdown exactly as it sits in analyzed/ — what a reviewer diffs and greps
//
// The viewer is a per-chapter element: its mode and its loaded text are local state, so
// switching one chapter never disturbs another, and the toggle can't outlive its chapter.

import { useState, useCallback } from 'react';
import { FileCode2, FileText } from 'lucide-react';
import { renderMarkdown } from '../markdown.js';

export default function MarkdownViewer({ text, fileName, loaded, onRequest, onToggleMode }) {
  const [mode, setMode] = useState('rendered');

  const switchTo = useCallback(
    (next) => {
      setMode(next);
      onToggleMode?.(next);
    },
    [onToggleMode],
  );

  const isRaw = mode === 'raw';

  return (
    <div className="mdview" data-mode={mode}>
      <div className="mdview-bar">
        <button
          type="button"
          className={`mdview-btn ${isRaw ? 'on' : ''}`}
          aria-pressed={isRaw}
          onClick={() => switchTo('raw')}
          title="Show the markdown source as stored"
        >
          <FileCode2 size={12} strokeWidth={2.4} aria-hidden /> Raw
        </button>
        <button
          type="button"
          className={`mdview-btn ${!isRaw ? 'on' : ''}`}
          aria-pressed={!isRaw}
          onClick={() => switchTo('rendered')}
          title="Show the chapter typeset"
        >
          <FileText size={12} strokeWidth={2.4} aria-hidden /> Rendered
        </button>
        <span className="mdview-src" title={fileName}>
          {fileName}
        </span>
      </div>
      {!loaded ? (
        <div className="mdview-raw">
          <button type="button" className="linkish" onClick={onRequest}>
            Load chapter to read it
          </button>
        </div>
      ) : isRaw ? (
        <pre className="mdview-raw">{text || '(empty chapter)'}</pre>
      ) : (
        <div
          className="mdview-rendered"
          dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }}
        />
      )}
    </div>
  );
}
