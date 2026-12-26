// src/components/deep-trace.jsx — the deepsearch expansion chain.
//
// Rendered as a flow so the operator can see WHY a deepsearch answer differs from a plain
// hybrid one: which chunks became seeds, what vocabulary they produced, which follow-up
// queries were embedded, and how many hits each pass returned.

function Step({ n, title, detail }) {
  return (
    <div className="step">
      <div className="n">{n}</div>
      <div className="body">
        <div className="title">{title}</div>
        {detail ? <div className="detail">{detail}</div> : null}
      </div>
    </div>
  );
}

export default function DeepTrace({ deep, query }) {
  if (!deep || !deep.enabled) return null;

  if (deep.error) {
    return (
      <div className="flow">
        <div className="step degraded">
          <div className="n">!</div>
          <div className="body">
            <div className="title">Expansion failed and degraded</div>
            <div className="detail">{deep.error}</div>
          </div>
        </div>
      </div>
    );
  }

  if (!deep.applied) {
    return (
      <div className="flow">
        <div className="step degraded">
          <div className="n">!</div>
          <div className="body">
            <div className="title">Expansion not applied</div>
            <div className="detail">
              the vector channel is unavailable or the seed set is empty; this equals a plain hybrid
              search
            </div>
          </div>
        </div>
      </div>
    );
  }

  const seeds = (deep.seeds || [])
    .slice(0, 5)
    .map((s) => `[${s.score}] ${s.title || '(untitled)'}`)
    .join('\n');
  const queries = (deep.queries || []).map((x, i) => `${i + 1}. ${x}`).join('\n');

  return (
    <div className="flow">
      <Step n={1} title="Seed query" detail={query || '(current query)'} />
      <Step
        n={2}
        title="Seed set"
        detail={`${deep.seeds.length} seed chunks (cosine above the floor)`}
      />
      {seeds ? <Step n={3} title="Seed sources" detail={seeds} /> : null}
      <Step n={4} title="Expansion terms" detail={(deep.terms || []).join('  ') || '(none)'} />
      {(deep.terms || []).length ? (
        <div className="terms">
          {deep.terms.map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      ) : null}
      <Step n={5} title="Expansion queries" detail={queries || '(none)'} />
      <Step
        n={6}
        title="Expansion hits"
        detail={`${deep.expansionHits}${deep.expansionQueries ? ` (deduped across ${deep.expansionQueries} queries)` : ''}`}
      />
      <Step
        n={7}
        title="Fusion and repair"
        detail={`three-way weighted RRF${deep.neighbors != null ? ` · ${deep.neighbors} neighbour chunk(s) added` : ''}`}
      />
    </div>
  );
}
