// src/main.jsx — console entry point.
//
// React 19 + Vite, no framework beyond that; all state lives here and is passed down, so a
// component never reaches for the DOM it was given. The page has three top-level views:
//   search        landing hero -> search dock + facets + hit list + reader drawer
//   traceability  requirement map / coverage matrix / gap board (components/traceability.jsx)
//   activity      compile fingerprint + telemetry events
//
// The address bar mirrors the current search (search-params.js writeUrl), so a copied URL
// restores the same query, filters, mode and tuning.

import { useState, useEffect, useCallback, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { AlertTriangle, RotateCw, SearchX, Eraser, Loader2, Sparkles } from 'lucide-react';
import {
  jfetch,
  copyText,
  citationOf,
  hitKey,
  chapterKey,
  fmtInt,
} from './api.js';
import {
  EXAMPLES,
  DEFAULT_PARAMS,
  readParams,
  writeUrl,
  buildRequest,
  activeFilterChips,
} from './search-params.js';
import AppHeader from './components/app-header.jsx';
import SearchPanel from './components/search-panel.jsx';
import Landing from './components/landing.jsx';
import FiltersPanel from './components/filters-panel.jsx';
import { IndexSummary, ServiceSummary, HistoryList } from './components/sidebar-cards.jsx';
import ResultToolbar from './components/result-toolbar.jsx';
import HitCard from './components/hit-card.jsx';
import SkeletonList from './components/skeleton.jsx';
import ReaderDrawer from './components/reader-drawer.jsx';
import TraceabilityViews from './components/traceability.jsx';
import ActivityView from './components/activity-view.jsx';
import FieldImpactView from './components/field-impact.jsx';
import CapabilityPanel from './components/capability-panel.jsx';
import HelpDialog from './components/help-dialog.jsx';
import Toast from './components/toast.jsx';

const NO_ANSWER = { phase: 'idle', data: null, error: null };

const TUNING_DEFAULTS = {
  wt: 0.5,
  wv: 0.5,
  lambda: 0.7,
  rrf: '60',
  factor: '10',
  rerank_off: false,
  deep_on: false,
  deep_seedk: '8',
  deep_minscore: '0.35',
  deep_neighbors: '1',
  deep_mode: 'titles',
};

function readView() {
  const v = new URLSearchParams(location.search).get('view');
  return v === 'traceability' || v === 'activity' || v === 'field-impact' || v === 'capabilities'
    ? v
    : 'search';
}

function readTheme() {
  const url = new URLSearchParams(location.search).get('theme');
  if (url) return url === 'dark';
  return localStorage.getItem('kqs-theme') === 'dark';
}

function readHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem('kqs-history') || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .map((x) =>
        typeof x === 'string'
          ? { q: x, ts: 0 }
          : { q: String(x?.q || ''), ts: Number(x?.ts) || 0 },
      )
      .filter((x) => x.q)
      .slice(0, 12);
  } catch {
    return [];
  }
}

function App() {
  const [params, setParams] = useState(readParams);
  const [view, setView] = useState(readView);
  const [health, setHealth] = useState(null);
  const [stats, setStats] = useState(null);
  const [libraries, setLibraries] = useState([]);
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState(null);
  const [hasRun, setHasRun] = useState(() =>
    Boolean(String(new URLSearchParams(location.search).get('q') || '').trim()),
  );
  const [history, setHistory] = useState(readHistory);
  const [activeIdx, setActiveIdx] = useState(null);
  const [chapterCache, setChapterCache] = useState({});
  const [dark, setDark] = useState(readTheme);
  const [helpOpen, setHelpOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [answer, setAnswer] = useState(NO_ANSWER);
  const [refreshing, setRefreshing] = useState(false);

  // Refs mirror the latest state for async callbacks and window-level listeners.
  const paramsRef = useRef(params);
  const viewRef = useRef(view);
  const hasRunRef = useRef(hasRun);
  const helpOpenRef = useRef(helpOpen);
  const runWithRef = useRef(null);
  const chapterRef = useRef({});
  const toastTimer = useRef(null);
  paramsRef.current = params;
  viewRef.current = view;
  hasRunRef.current = hasRun;
  helpOpenRef.current = helpOpen;

  const notify = useCallback((msg, tone = 'ok') => {
    setToast({ msg, tone });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2400);
  }, []);

  /* ---------- theme (deep-linkable via ?theme=dark; remembered in localStorage) ---------- */
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('kqs-theme', dark ? 'dark' : 'light');
  }, [dark]);

  /* ---------- health + index stats polling ---------- */
  const refresh = useCallback(async (opts = {}) => {
    const lib = paramsRef.current.library;
    const qs = lib ? `?library=${encodeURIComponent(lib)}` : '';
    if (opts.manual) setRefreshing(true);
    await Promise.allSettled([
      jfetch('/health')
        .then(setHealth)
        .catch(() => setHealth((h) => ({ ...(h || {}), ok: false }))),
      jfetch(`/stats${qs}`)
        .then(setStats)
        .catch(() => {}),
    ]);
    if (opts.manual) setRefreshing(false);
  }, []);

  const runWith = useCallback(async (p) => {
    const query = String(p.q || '').trim();
    if (!query) return;
    setRunning(true);
    setRunError(null);
    setHasRun(true);
    setAnswer(NO_ANSWER);
    const payload = buildRequest(p);
    try {
      const r = await jfetch('/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      setResult(r);
      setActiveIdx(null);
      setHistory((prev) => {
        const next = [{ q: query, ts: Date.now() }, ...prev.filter((x) => x.q !== query)].slice(
          0,
          12,
        );
        try {
          localStorage.setItem('kqs-history', JSON.stringify(next));
        } catch {
          /* private mode: history stays in memory for this tab */
        }
        return next;
      });
    } catch (e) {
      setResult(null);
      setRunError(e?.msg || e?.message || String(e));
    } finally {
      setRunning(false);
    }
  }, []);
  runWithRef.current = runWith;

  // Deep links replay once on mount; libraries are loaded for the header switcher.
  useEffect(() => {
    refresh();
    jfetch('/libraries')
      .then((d) => setLibraries(Array.isArray(d?.libraries) ? d.libraries : []))
      .catch(() => {});
    const id = setInterval(() => refresh(), 20000);
    if (String(paramsRef.current.q || '').trim()) {
      setTimeout(() => runWithRef.current?.(paramsRef.current), 0);
    }
    return () => clearInterval(id);
  }, [refresh]);

  /* ---------- state writers ---------- */
  const changeView = useCallback((v) => {
    viewRef.current = v;
    setView(v);
    writeUrl(paramsRef.current, v);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const onParams = useCallback((patch, opts = {}) => {
    const prev = paramsRef.current;
    const next = typeof patch === 'function' ? patch(prev) : { ...prev, ...patch };
    paramsRef.current = next;
    setParams(next);
    writeUrl(next, viewRef.current);
    if (opts.rerun && String(next.q || '').trim()) runWithRef.current?.(next);
  }, []);

  const onRun = useCallback(() => {
    runWithRef.current?.(paramsRef.current);
  }, []);

  const pickQuery = useCallback(
    (q) => {
      const next = { ...paramsRef.current, q };
      paramsRef.current = next;
      setParams(next);
      if (viewRef.current !== 'search') {
        viewRef.current = 'search';
        setView('search');
      }
      writeUrl(next, 'search');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      runWithRef.current?.(next);
    },
    [],
  );

  const clearHistory = useCallback(() => {
    setHistory([]);
    localStorage.removeItem('kqs-history');
  }, []);

  const onLibrary = useCallback(
    (lib) => {
      const next = { ...paramsRef.current, library: lib };
      paramsRef.current = next;
      setParams(next);
      writeUrl(next, viewRef.current);
      setAnswer(NO_ANSWER);
      jfetch(`/stats?library=${encodeURIComponent(lib)}`)
        .then(setStats)
        .catch(() => {});
      if (String(next.q || '').trim() && hasRunRef.current) runWithRef.current?.(next);
    },
    [],
  );

  const onFilter = useCallback(
    (field, value) => {
      const v = String(value ?? '').trim();
      if (!v) return;
      const patch =
        field === 'doc'
          ? { f_doc: v }
          : field === 'org'
            ? { f_org: v }
            : field === 'system'
              ? { f_system: v }
              : field === 'class'
                ? { f_class: [v] }
                : field === 'kind'
                  ? { f_kind: [v] }
                  : null;
      if (patch) onParams(patch, { rerun: true });
    },
    [onParams],
  );

  const dataView = view === 'search';

  const clearSearchState = useCallback(() => {
    setResult(null);
    setRunError(null);
    setHasRun(false);
    setAnswer(NO_ANSWER);
    setActiveIdx(null);
  }, []);

  const resetTuning = useCallback(() => {
    onParams({ ...TUNING_DEFAULTS }, { rerun: true });
  }, [onParams]);

  const applyLibraryDefault = useCallback(() => {
    const libs = libraries || [];
    const def = libs.find((l) => l.access?.default) || libs[0];
    if (def?.id) onLibrary(def.id);
  }, [libraries, onLibrary]);

  /* ---------- chapter loading (cached; failures fall back to the matched chunk) ---------- */
  const loadChapter = useCallback(async (doc, file) => {
    const key = chapterKey(doc, file);
    const prev = chapterRef.current[key];
    if (prev && !prev.error) return;
    if (prev?.loading) return;
    chapterRef.current = { ...chapterRef.current, [key]: { loading: true } };
    setChapterCache(chapterRef.current);
    const lib = paramsRef.current.library;
    const qs = `doc=${encodeURIComponent(doc)}&file=${encodeURIComponent(file)}${
      lib ? `&library=${encodeURIComponent(lib)}` : ''
    }`;
    try {
      const ch = await jfetch(`/chapter?${qs}`);
      chapterRef.current = {
        ...chapterRef.current,
        [key]: {
          text: ch?.text || '',
          reconstructed: ch?.reconstructed === true,
          title: ch?.title || '',
          pages: Array.isArray(ch?.pages) ? ch.pages : null,
        },
      };
    } catch (e) {
      chapterRef.current = {
        ...chapterRef.current,
        [key]: { error: e?.msg || e?.message || String(e) },
      };
    }
    setChapterCache(chapterRef.current);
  }, []);

  /* ---------- actions: copy / export / answer synthesis ---------- */
  const copyHit = useCallback(
    async (hit) => {
      const ok = await copyText(citationOf(hit));
      notify(ok ? '已复制引用' : '复制失败，请手动选择文本', ok ? 'ok' : 'error');
      return ok;
    },
    [notify],
  );

  const copyAllCitations = useCallback(async () => {
    const rows = result?.results || [];
    if (!rows.length) return;
    const text = rows.map((h, i) => `${i + 1}. ${citationOf(h)}`).join('\n');
    const ok = await copyText(text);
    notify(ok ? `已复制 ${rows.length} 条引用` : '复制失败，请手动选择文本', ok ? 'ok' : 'error');
  }, [result, notify]);

  const exportJson = useCallback(() => {
    if (!result) return;
    const p = paramsRef.current;
    const data = {
      query: String(p.q || '').trim(),
      exportedAt: new Date().toISOString(),
      params: buildRequest(p),
      total: result.total,
      returned: result.returned,
      rerankMode: result.rerankMode,
      degraded: result.degraded,
      timings: result.timings,
      deep: result.deep ?? null,
      results: result.results,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kms-results-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify('已导出 JSON 文件');
  }, [result, notify]);

  const synthesize = useCallback(async () => {
    const q = String(paramsRef.current.q || '').trim();
    if (!q) return;
    setAnswer({ phase: 'loading', data: null, error: null });
    try {
      const payload = { q, mode: 'compact' };
      if (paramsRef.current.library) payload.library = paramsRef.current.library;
      const data = await jfetch('/synthesize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      setAnswer({ phase: 'ready', data, error: null });
    } catch (e) {
      setAnswer({
        phase: 'error',
        data: null,
        error: e?.msg || e?.message || String(e),
      });
    }
  }, []);

  /* ---------- logout: clear the tab's token and return to the gate ---------- */
  const logout = useCallback(() => {
    try {
      sessionStorage.removeItem('kqs-token');
    } catch {
      /* ignore */
    }
    location.replace('/query.html');
  }, []);

  /* ---------- keyboard shortcuts ---------- */
  useEffect(() => {
    const onKey = (e) => {
      const el = e.target;
      const tag = String(el?.tagName || '').toLowerCase();
      const typing =
        tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(el?.isContentEditable);
      const meta = e.metaKey || e.ctrlKey;
      const key = String(e.key || '');

      if ((meta && key.toLowerCase() === 'k') || (key === '/' && !typing && !meta)) {
        e.preventDefault();
        if (viewRef.current !== 'search') changeView('search');
        requestAnimationFrame(() => {
          const q = document.getElementById('q');
          q?.focus();
          q?.select?.();
        });
        return;
      }
      if (meta && key === 'Enter' && viewRef.current === 'search') {
        e.preventDefault();
        runWithRef.current?.(paramsRef.current);
        return;
      }
      if (key === 'Escape') {
        if (helpOpenRef.current) {
          setHelpOpen(false);
          return;
        }
        setActiveIdx(null);
        return;
      }
      if (key === '?' && !typing && !meta) {
        e.preventDefault();
        setHelpOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [changeView]);

  /* ---------- derived ---------- */
  const activeHit =
    activeIdx != null && result?.results ? result.results[activeIdx] || null : null;
  const hasFilters = activeFilterChips(params).length > 0;
  const libraryId = params.library || libraries.find((l) => l.access?.default)?.id || libraries[0]?.id || 'default';
  const lastIndexed = stats?.build?.last_index_at;

  return (
    <>
      <AppHeader
        view={view}
        onView={changeView}
        health={health}
        uptimeMs={health?.ingest?.uptimeMs ?? null}
        dark={dark}
        onToggleTheme={() => setDark((v) => !v)}
        onHelp={() => setHelpOpen(true)}
        onLogout={logout}
        libraries={{ libraries }}
        library={params.library || libraries.find((l) => l.access?.default)?.id || ''}
        onLibrary={onLibrary}
        onRefresh={() => refresh({ manual: true })}
        refreshing={refreshing}
      />

      <main className="app-main">
        {dataView && !hasRun ? (
          <Landing
            search={
              <SearchPanel
                variant="hero"
                params={params}
                onParams={onParams}
                onRun={onRun}
                running={running}
                autoFocus
              />
            }
            stats={stats}
            health={health}
            library={libraryId}
            history={history}
            onPickExample={pickQuery}
            onPickHistory={pickQuery}
            onClearHistory={clearHistory}
          />
        ) : null}

        {dataView && hasRun ? (
          <>
            <SearchPanel
              variant="compact"
              params={params}
              onParams={onParams}
              onRun={onRun}
              running={running}
              autoRerun={hasRun}
            />

            <div className="workspace">
              <aside className="workspace-side" aria-label="筛选与状态">
                <FiltersPanel params={params} onParams={onParams} autoRerun={hasRun} />
                <IndexSummary stats={stats} library={libraryId} />
                <ServiceSummary health={health} stats={stats} />
                <HistoryList
                  history={history}
                  onPick={pickQuery}
                  onClear={clearHistory}
                />
                {lastIndexed ? (
                  <p className="side-foot">最近索引：{String(lastIndexed).slice(0, 10)}</p>
                ) : null}
              </aside>

              <section className="workspace-main" aria-label="检索结果">
                {runError ? (
                  <div className="state-card error" role="alert">
                    <div className="state-icon">
                      <AlertTriangle size={22} aria-hidden />
                    </div>
                    <h3>检索失败</h3>
                    <p>{runError}</p>
                    <div className="state-actions">
                      <button
                        type="button"
                        className="btn primary sm"
                        onClick={() => runWithRef.current?.(paramsRef.current)}
                      >
                        <RotateCw size={13} aria-hidden /> 重试
                      </button>
                    </div>
                  </div>
                ) : null}

                {running && result ? (
                  <div className="refreshing-line" role="status">
                    <Loader2 size={14} className="spin" aria-hidden /> 正在用新条件重新检索…
                  </div>
                ) : null}

                {result ? (
                  <ResultToolbar
                    result={result}
                    params={params}
                    running={running}
                    answer={answer}
                    onSynthesize={synthesize}
                    onCloseAnswer={() => setAnswer(NO_ANSWER)}
                    onCopyAll={copyAllCitations}
                    onExport={exportJson}
                  />
                ) : null}

                {running && !result ? <SkeletonList rows={Math.min(4, Number(params.limit) || 4)} /> : null}

                {result && result.results?.length ? (
                  <div className="hit-list">
                    {result.results.map((hit, i) => (
                      <HitCard
                        key={`${hitKey(hit)}-${i}`}
                        hit={hit}
                        index={i}
                        query={params.q}
                        active={activeIdx === i}
                        onOpen={() => setActiveIdx(i)}
                        onCopy={() => copyHit(hit)}
                        onFilter={onFilter}
                      />
                    ))}
                    <div className="result-end">
                      已显示 {fmtInt(result.returned)} 条，共命中 {fmtInt(result.total)} 条
                      {result.total > result.returned
                        ? ' · 可通过筛选条件缩小范围，或调大“每页”数量查看更多'
                        : ''}
                    </div>
                  </div>
                ) : null}

                {result && !running && !result.results?.length && !runError ? (
                  <div className="state-card">
                    <div className="state-icon">
                      <SearchX size={22} aria-hidden />
                    </div>
                    <h3>没有找到匹配的结果</h3>
                    <p>
                      试试更短或更通用的关键词；检查左侧筛选条件；或切回混合检索、开启深度扩展后再试。
                    </p>
                    <div className="state-actions">
                      {hasFilters ? (
                        <button
                          type="button"
                          className="btn ghost sm"
                          onClick={() =>
                            onParams(
                              {
                                f_org: '',
                                f_system: '',
                                f_doc: '',
                                f_class: [],
                                f_kind: [],
                              },
                              { rerun: true },
                            )
                          }
                        >
                          <Eraser size={13} aria-hidden /> 清除全部筛选
                        </button>
                      ) : null}
                      <button type="button" className="btn ghost sm" onClick={resetTuning}>
                        <RotateCw size={13} aria-hidden /> 恢复默认高级参数
                      </button>
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => pickQuery(EXAMPLES[0].q)}
                      >
                        <Sparkles size={13} aria-hidden /> 试试示例：{EXAMPLES[0].q}
                      </button>
                    </div>
                  </div>
                ) : null}

                {!running && !result && !runError ? (
                  <div className="state-card">
                    <div className="state-icon">
                      <Sparkles size={22} aria-hidden />
                    </div>
                    <h3>输入关键词开始检索</h3>
                    <p>按 / 聚焦检索框，按 ⌘/Ctrl + Enter 执行当前检索。</p>
                    <div className="state-actions">
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => {
                          clearSearchState();
                          applyLibraryDefault();
                        }}
                      >
                        回到搜索首页
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>
            </div>
          </>
        ) : null}

        {view === 'traceability' ? (
          <div className="view-wrap">
            <TraceabilityViews />
          </div>
        ) : null}

        {view === 'activity' ? (
          <div className="view-wrap">
            <ActivityView library={params.library} />
          </div>
        ) : null}

        {view === 'field-impact' ? (
          <div className="view-wrap">
            <FieldImpactView />
          </div>
        ) : null}

        {view === 'capabilities' ? (
          <div className="view-wrap">
            <CapabilityPanel />
          </div>
        ) : null}
      </main>

      <ReaderDrawer
        hit={activeHit}
        index={activeIdx ?? 0}
        total={result?.results?.length || 0}
        query={params.q}
        chapterCache={chapterCache}
        loadChapter={loadChapter}
        onClose={() => setActiveIdx(null)}
        onPrev={() => setActiveIdx((i) => Math.max(0, (i ?? 0) - 1))}
        onNext={() =>
          setActiveIdx((i) =>
            Math.min((result?.results?.length || 1) - 1, (i ?? 0) + 1),
          )
        }
        onCopy={() => (activeHit ? copyHit(activeHit) : false)}
      />

      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <Toast toast={toast} />
      <footer className="app-foot">
        <span>KMS · Knowledge Query Console</span>
        <span className="foot-dot" aria-hidden>·</span>
        <span>只读检索控制台 · 索引变更请使用运维 CLI 或管理接口</span>
        <span className="foot-dot" aria-hidden>·</span>
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => changeView(view === 'field-impact' ? 'search' : 'field-impact')}
        >
          {view === 'field-impact' ? '返回检索' : '字段影响分析'}
        </button>
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => changeView(view === 'capabilities' ? 'search' : 'capabilities')}
        >
          {view === 'capabilities' ? '返回检索' : '全能力投影'}
        </button>
      </footer>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
