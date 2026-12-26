// src/highlight.js — term highlighting for snippets.
//
// Returns a React fragment so the marked terms are real elements rather than innerHTML.

export function highlight(text, q) {
  const terms = String(q || '')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const str = String(text);
  if (!terms.length) return str;
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(${escaped.join('|')})`, 'gi');
  const out = [];
  let last = 0;
  let key = 0;
  for (const m of str.matchAll(re)) {
    if (m.index > last) out.push(str.slice(last, m.index));
    out.push(<mark key={`m${key++}`}>{m[0]}</mark>);
    last = m.index + m[0].length;
  }
  out.push(str.slice(last));
  return out;
}
