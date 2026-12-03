import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, LayoutList, List, Search, Sparkles, Square, WandSparkles } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TemplatePicker } from "@/components/TemplatePicker";
import type { AiFixes } from "@/core/ai-fix";
import type { Translator } from "@/i18n";
import { trpc } from "@/providers/trpc";
import { BOOKMARK_ORDER, DEFAULT_CATEGORY, sortCategories, type BackupSummary, type LibraryEntry, type MatchResult, type SourceManga } from "@contracts/nimbus";

const PAGE_SIZE = 25;

export function ReviewTable({ t, entries, matches, aiFixes, template, onTemplate, onEntry, onMatch, onBulkCategory, onApplyAiFix, onDismissAiFix, onStartMatch, onStopMatch, onNext, matching, matchProgress, showNsfw, onLog, onRefreshExtensions, refreshingExtensions, onRestoreFactory }: {
  t: Translator;
  entries: LibraryEntry[];
  matches: Record<string, MatchResult>;
  aiFixes: AiFixes;
  template?: BackupSummary;
  onTemplate: (template: BackupSummary) => void;
  onEntry: (entry: LibraryEntry) => void;
  onMatch: (entryId: string, match: MatchResult) => void;
  onBulkCategory: (from: string, to: string) => void;
  onApplyAiFix: (entryId: string) => void;
  onDismissAiFix: (entryId: string) => void;
  onStartMatch: () => void;
  onStopMatch: () => void;
  onNext: () => void;
  matching: boolean;
  matchProgress: { done: number; total: number };
  showNsfw: boolean;
  onLog: (message: string) => void;
  onRefreshExtensions?: () => void;
  refreshingExtensions?: boolean;
  onRestoreFactory?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [category, setCategory] = useState("all");
  const [view, setView] = useState<"grouped" | "flat">("grouped");
  const [page, setPage] = useState(0);
  const [manualEntry, setManualEntry] = useState<LibraryEntry>();
  const [manualQuery, setManualQuery] = useState("");
  const [manualResult, setManualResult] = useState<MatchResult>();
  const [manualChoice, setManualChoice] = useState("");
  const manualSearch = trpc.nimbus.manualSearch.useMutation();
  const canSearch = Boolean(template?.sources.some((source) => source.name === "Senkuro" && source.installed && /^\d+$/.test(source.id)));
  const categories = useMemo(() => sortCategories(entries.map((entry) => entry.category || DEFAULT_CATEGORY)), [entries]);
  // Every canonical bookmark is offered in the per-entry selector even when no
  // entry uses it yet; custom categories found in the library stay selectable.
  const categoryOptions = useMemo(() => sortCategories([...BOOKMARK_ORDER, DEFAULT_CATEGORY, ...categories]), [categories]);
  const filtered = useMemo(() => entries.filter((entry) => {
    const match = matches[entry.id];
    const matchStatus = match?.status || "pending";
    return (!query || `${entry.title} ${entry.altTitles.join(" ")}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
      && (status === "all" || (status === "matched" ? ["matched", "manual"].includes(matchStatus) : matchStatus === status)) && (category === "all" || entry.category === category);
  }), [entries, matches, query, status, category]);
  const grouped = useMemo(() => categories
    .map((name) => ({ name, items: filtered.filter((entry) => (entry.category || DEFAULT_CATEGORY) === name) }))
    .filter((group) => group.items.length), [categories, filtered]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const visible = filtered.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
  useEffect(() => { setPage(0); }, [query, status, category]);
  useEffect(() => { if (page >= pages) setPage(pages - 1); }, [page, pages]);
  const counts = useMemo(() => ({
    matched: entries.filter((entry) => matches[entry.id]?.status === "matched" || matches[entry.id]?.status === "manual").length,
    missing: entries.filter((entry) => matches[entry.id]?.status === "not_found").length,
    errors: entries.filter((entry) => matches[entry.id]?.status === "error").length,
  }), [entries, matches]);

  const openManual = (entry: LibraryEntry) => {
    setManualEntry(entry);
    setManualQuery(entry.title.replace(/[…‥]+$/, ""));
    setManualResult(undefined);
    setManualChoice("");
  };

  const runManual = () => {
    const source = template?.sources.find((item) => item.name === "Senkuro");
    if (!source || !manualEntry) return;
    manualSearch.mutate({ query: manualQuery, sourceId: source.id }, {
      onSuccess: (result) => {
        setManualResult(result);
        setManualChoice(result.selected?.id || result.candidates[0]?.id || "");
      },
    });
  };

  const renderMatch = (entry: LibraryEntry) => {
    const match = matches[entry.id];
    if (!match) return <span className="status-label pending">{t("pending")}</span>;
    if (match.status === "error") return <span className="status-label error" title={match.error}>{t("errors")}</span>;
    if (match.status === "not_found") return <span className="status-label missing">{t("notFound")}</span>;
    return <div className="match-review-control"><select aria-label={`${t("match")}: ${entry.title}`} value={match.selected?.id || ""} onChange={(event) => {
      const selected = match.candidates.find((candidate) => candidate.id === event.target.value);
      if (selected) onMatch(entry.id, { ...match, selected, status: "manual", resolved: false, confirmed: false });
    }}>
      {match.candidates.map((candidate) => <option key={`${candidate.source}-${candidate.id}`} value={candidate.id}>{candidate.source} · {candidate.title} · {candidate.chapters.length}</option>)}
    </select><small>{match.selected?.matchedBy?.length ? t("searchBy", { sources: match.selected.matchedBy.join(" + ") }) : t("sourceOnly")}</small><button type="button" className={match.confirmed ? "secondary-button" : "text-button"} onClick={() => onMatch(entry.id, { ...match, confirmed: !match.confirmed })}>{match.confirmed ? t("confirmedLabel") : t("confirm")}</button></div>;
  };

  const renderCategorySelect = (entry: LibraryEntry) => (
    <select value={entry.category || DEFAULT_CATEGORY} aria-label={`${t("category")}: ${entry.title}`} onChange={(event) => onEntry({ ...entry, category: event.target.value })}>
      {categoryOptions.map((name) => <option key={name}>{name}</option>)}
    </select>
  );

  const renderRow = (entry: LibraryEntry) => {
    const match = matches[entry.id];
    const selected = match?.selected;
    return <tr key={entry.id}>
      <td><div className="title-cell">
        {selected?.cover && (showNsfw || !entry.isNsfw) && <img src={selected.cover} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />}
        <div><input className="title-input" value={entry.title} onChange={(event) => onEntry({ ...entry, title: event.target.value })} />
          {entry.truncated && <span className="truncated-badge" title={t("truncatedNote")}>{t("truncatedBadge")}</span>}
          {aiFixes[entry.id] && <span className="ai-suggestion"><Sparkles size={12} />{t("aiSuggests")}: {aiFixes[entry.id].title}
            <button type="button" className="text-button" onClick={() => onApplyAiFix(entry.id)}>{t("apply")}</button>
            <button type="button" className="ai-dismiss" aria-label={t("cancel")} onClick={() => onDismissAiFix(entry.id)}>×</button></span>}
          <details><summary>{t("origins")} · {entry.origins.length}</summary><div>{entry.origins.map((origin, index) => <p key={`${origin.source}-${index}`}>{origin.source}: {origin.read}/{origin.total}</p>)}</div></details>
        </div></div></td>
      <td><div className="progress-inputs"><input type="number" min={0} value={entry.read} aria-label={`${t("progress")}: ${entry.title}`} onChange={(event) => onEntry({ ...entry, read: Math.max(0, Number(event.target.value)) })} /><span>/</span><input type="number" min={0} value={entry.total} aria-label={`${t("chaptersShort")}: ${entry.title}`} onChange={(event) => onEntry({ ...entry, total: Math.max(0, Number(event.target.value)) })} /></div></td>
      <td>{renderCategorySelect(entry)}</td>
      <td>{renderMatch(entry)}{selected && <small>{selected.chapters.length} {t("chaptersShort")}</small>}</td>
      <td><button type="button" className="text-button" disabled={!canSearch} onClick={() => openManual(entry)}>{t("manualSearch")}</button></td>
    </tr>;
  };

  const renderMobile = (entry: LibraryEntry) => <article key={entry.id} className="mobile-entry">
    <input className="title-input" value={entry.title} onChange={(event) => onEntry({ ...entry, title: event.target.value })} />
    {entry.truncated && <span className="truncated-badge" title={t("truncatedNote")}>{t("truncatedBadge")}</span>}
    {aiFixes[entry.id] && <span className="ai-suggestion"><Sparkles size={12} />{t("aiSuggests")}: {aiFixes[entry.id].title}
      <button type="button" className="text-button" onClick={() => onApplyAiFix(entry.id)}>{t("apply")}</button>
      <button type="button" className="ai-dismiss" aria-label={t("cancel")} onClick={() => onDismissAiFix(entry.id)}>×</button></span>}
    <div className="mobile-entry-meta"><div className="progress-inputs"><input type="number" min={0} value={entry.read} onChange={(event) => onEntry({ ...entry, read: Math.max(0, Number(event.target.value)) })} /><span>/</span><input type="number" min={0} value={entry.total} onChange={(event) => onEntry({ ...entry, total: Math.max(0, Number(event.target.value)) })} /></div>
      {renderCategorySelect(entry)}</div>
    <div className="mobile-match">{renderMatch(entry)}<button type="button" className="text-button" disabled={!canSearch} onClick={() => openManual(entry)}>{t("manualSearch")}</button></div>
    <details><summary>{t("origins")} · {entry.origins.length}</summary><div>{entry.origins.map((origin, index) => <p key={`${origin.source}-${index}`}>{origin.source}: {origin.read}/{origin.total}</p>)}</div></details>
  </article>;

  const renderGroup = (name: string, items: LibraryEntry[]) => <section className="bookmark-group" key={name}>
    <header className="bookmark-group-head">
      <h2>{name}<span className="bookmark-group-count">{items.length}</span></h2>
      <label className="bookmark-move">{t("moveAllTo")}<select value="" aria-label={`${t("moveAllTo")}: ${name}`} onChange={(event) => { if (event.target.value) onBulkCategory(name, event.target.value); }}>
        <option value="" disabled>{t("chooseBookmark")}</option>
        {categoryOptions.filter((option) => option !== name).map((option) => <option key={option} value={option}>{option}</option>)}
      </select></label>
    </header>
    <div className="data-table-wrap">
      <table className="data-table"><thead><tr><th>{t("title")}</th><th>{t("progress")}</th><th>{t("category")}</th><th>{t("match")}</th><th>{t("actions")}</th></tr></thead>
        <tbody>{items.map(renderRow)}</tbody>
      </table>
      <div className="mobile-entry-list">{items.map(renderMobile)}</div>
    </div>
  </section>;

  return (
    <section className="workspace-section review-section">
      <div className="section-heading"><div><span className="eyebrow">02 / {t("review")}</span><h1>{t("reviewTitle")}</h1><p>{t("reviewHint")}</p></div>
        <div className="match-cta-wrap">
          <button type="button" className={matching ? "secondary-button match-cta" : "primary-button match-cta"} onClick={matching ? onStopMatch : onStartMatch} disabled={!template}>
            {matching ? <><Square size={16} />{t("stopMatch")}</> : <><WandSparkles size={16} />{Object.keys(matches).length ? t("rematch") : t("startMatch")}</>}
          </button>
          {matching && <small>{t("matching")}: {matchProgress.done}/{matchProgress.total}</small>}
        </div>
      </div>
      <TemplatePicker t={t} template={template} onTemplate={onTemplate} onLog={onLog} onRefresh={onRefreshExtensions} refreshing={refreshingExtensions} onRestoreFactory={onRestoreFactory} />
      <div className="source-choice" role="radiogroup" aria-label={t("matchSources")}>
        <span className="source-choice-label">{t("matchSources")}</span>
        <div className="source-choice-cards">
          <button type="button" className="source-card active" aria-checked="true"><strong>Senkuro</strong><small>{t("sourceActive")}</small></button>
          <button type="button" className="source-card" disabled aria-disabled="true"><strong>Shikimori</strong><small>{t("soon")}</small></button>
          <button type="button" className="source-card" disabled aria-disabled="true"><strong>AniList</strong><small>{t("soon")}</small></button>
        </div>
      </div>
      <div className="match-stats">
        <span><strong>{entries.length}</strong>{t("titles")}</span><span><strong>{counts.matched}</strong>{t("matched")}</span>
        <span><strong>{counts.missing}</strong>{t("notFound")}</span><span><strong>{counts.errors}</strong>{t("errors")}</span>
      </div>
      {matching && <div className="match-progress" role="status"><div style={{ transform: `scaleX(${matchProgress.total ? matchProgress.done / matchProgress.total : 0})` }} /><span>{t("matching")}: {matchProgress.done}/{matchProgress.total}</span></div>}
      <p className="resolver-note">{t("autoMatchHint")}</p>
      <div className="table-filters">
        <label className="search-field"><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("search")} /></label>
        <select value={status} onChange={(event) => setStatus(event.target.value)} aria-label={t("allStatuses")}>
          <option value="all">{t("allStatuses")}</option><option value="matched">{t("matched")}</option><option value="not_found">{t("notFound")}</option><option value="error">{t("errors")}</option><option value="pending">{t("pending")}</option>
        </select>
        <select value={category} onChange={(event) => setCategory(event.target.value)} aria-label={t("allCategories")}>
          <option value="all">{t("allCategories")}</option>{categories.map((name) => <option key={name}>{name}</option>)}
        </select>
        <div className="segmented view-switch" role="group" aria-label={t("viewMode")}>
          <button type="button" className={view === "grouped" ? "active" : ""} onClick={() => setView("grouped")}><List size={14} />{t("groupedView")}</button>
          <button type="button" className={view === "flat" ? "active" : ""} onClick={() => setView("flat")}><LayoutList size={14} />{t("flatView")}</button>
        </div>
      </div>
      {view === "grouped" ? (
        <div className="bookmark-groups">
          {grouped.map((group) => renderGroup(group.name, group.items))}
          {!grouped.length && <div className="empty-state"><strong>{t("emptyTitle")}</strong><p>{t("emptyHint")}</p></div>}
        </div>
      ) : (
        <div className="data-table-wrap">
          <table className="data-table"><thead><tr><th>{t("title")}</th><th>{t("progress")}</th><th>{t("category")}</th><th>{t("match")}</th><th>{t("actions")}</th></tr></thead>
            <tbody>{visible.map(renderRow)}</tbody>
          </table>
          <div className="mobile-entry-list">{visible.map(renderMobile)}</div>
          {!visible.length && <div className="empty-state"><strong>{t("emptyTitle")}</strong><p>{t("emptyHint")}</p></div>}
        </div>
      )}
      <div className="table-footer">
        {view === "flat" ? <div className="pagination"><button type="button" aria-label={t("previous")} disabled={page === 0} onClick={() => setPage((value) => value - 1)}><ChevronLeft /></button><span>{t("page")} {page + 1} {t("of")} {pages}</span><button type="button" aria-label={t("next")} disabled={page >= pages - 1} onClick={() => setPage((value) => value + 1)}><ChevronRight /></button></div> : <span />}
        <button type="button" className={matching ? "secondary-button" : "primary-button"} onClick={matching ? onStopMatch : onStartMatch} disabled={!template}>
          {matching ? <><Square size={15} />{t("stopMatch")}</> : Object.keys(matches).length ? t("rematch") : t("startMatch")}
        </button>
        <button type="button" className="primary-button" disabled={!Object.keys(matches).length || matching} onClick={onNext}>{t("next")}</button>
      </div>

      <Dialog open={Boolean(manualEntry)} onOpenChange={(open) => { if (!open) setManualEntry(undefined); }}>
        <DialogContent className="manual-dialog"><DialogHeader><DialogTitle>{t("manualSearch")}</DialogTitle><DialogDescription>{t("manualSearchHint")}</DialogDescription></DialogHeader>
          <form className="manual-search-form" onSubmit={(event) => { event.preventDefault(); runManual(); }}><input autoFocus value={manualQuery} onChange={(event) => setManualQuery(event.target.value)} /><button type="submit" className="primary-button" disabled={manualSearch.isPending || !manualQuery.trim()}>{t("search")}</button></form>
          {manualSearch.error && <div className="error-banner">{manualSearch.error.message}</div>}
          {manualResult && <div className="candidate-list">{manualResult.candidates.length ? manualResult.candidates.map((candidate: SourceManga) => <label key={candidate.id} className={manualChoice === candidate.id ? "candidate active" : "candidate"}>
            <input type="radio" name="candidate" value={candidate.id} checked={manualChoice === candidate.id} onChange={() => setManualChoice(candidate.id)} />
            <span><strong>{candidate.title}</strong><small>{candidate.source} · {candidate.chapters.length} {t("chaptersShort")}</small></span>
          </label>) : <p>{t("noCandidates")}</p>}</div>}
          <button type="button" className="primary-button" disabled={!manualChoice || !manualEntry || !manualResult} onClick={() => {
            if (!manualEntry || !manualResult) return;
            const selected = manualResult.candidates.find((candidate) => candidate.id === manualChoice);
            if (!selected) return;
            onMatch(manualEntry.id, { ...manualResult, entryId: manualEntry.id, selected, status: "manual", resolved: false, confirmed: false });
            setManualEntry(undefined);
          }}>{t("apply")}</button>
        </DialogContent>
      </Dialog>
    </section>
  );
}
