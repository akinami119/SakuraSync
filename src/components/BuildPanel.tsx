import { useMemo, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Check, Download, FileArchive, LoaderCircle } from "lucide-react";
import { hasLargeDiscrepancy, sortCategories, type BackupSummary, type LibraryEntry, type MatchResult } from "@contracts/nimbus";
import { downloadBlob, timestampedFilename } from "@/core/download";
import { TemplatePicker } from "@/components/TemplatePicker";
import type { Translator } from "@/i18n";
import type { CompletedBuild } from "@/types/workspace";

export function BuildPanel({ t, entries, matches, template, onTemplate, categoryNames, onCategoryNames, categoryOrder, onCategoryOrder, selectedCategories, onSelectedCategories, onBuilt, onBack, onLog, onRefreshExtensions, refreshingExtensions, onRestoreFactory }: {
  t: Translator;
  entries: LibraryEntry[];
  matches: Record<string, MatchResult>;
  template?: BackupSummary;
  onTemplate: (template: BackupSummary) => void;
  // Kept for backward compatibility of the workspace state; the UI now always
  // builds a fresh library copy ("new"), so the append mode is hidden.
  mode: "new" | "append";
  onMode: (mode: "new" | "append") => void;
  categoryNames: Record<string, string>;
  onCategoryNames: (names: Record<string, string>) => void;
  categoryOrder: string[];
  onCategoryOrder: (order: string[]) => void;
  selectedCategories: string[];
  onSelectedCategories: (categories: string[]) => void;
  onBuilt: (build: CompletedBuild) => void;
  onBack: () => void;
  onLog: (message: string) => void;
  onRefreshExtensions?: () => void;
  refreshingExtensions?: boolean;
  onRestoreFactory?: () => void;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const discovered = useMemo(() => sortCategories(entries.map((entry) => entry.category || "Сортировка")), [entries]);
  const ordered = [...categoryOrder.filter((name) => discovered.includes(name)), ...discovered.filter((name) => !categoryOrder.includes(name))];
  const includedEntries = entries.filter((entry) => selectedCategories.includes(entry.category));
  const includedCategories = ordered.filter((name) => selectedCategories.includes(name));
  const unresolved = includedEntries.filter((entry) => {
    const match = matches[entry.id];
    return Boolean(match?.selected && hasLargeDiscrepancy(entry, match.selected) && !match.resolved);
  });
  const matchedCount = includedEntries.filter((entry) => matches[entry.id]?.selected && matches[entry.id]?.strategy !== "skip").length;

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= ordered.length) return;
    const next = [...ordered];
    [next[index], next[target]] = [next[target], next[index]];
    onCategoryOrder(next);
  };

  const toggle = (name: string) => {
    onSelectedCategories(selectedCategories.includes(name) ? selectedCategories.filter((item) => item !== name) : [...selectedCategories, name]);
  };

  const mappedEntries = includedEntries.map((entry) => ({ ...entry, category: categoryNames[entry.category]?.trim() || entry.category }));

  const makeTmb = async () => {
    if (!template) return;
    setBusy("tmb"); setError(""); setNotice("");
    try {
      const filename = timestampedFilename("sakurasync", "tmb");
      const { buildTmb } = await import("@/core/tmb");
      const result = await buildTmb({
        template: template.buffer.slice(0), templateName: template.name, entries: includedEntries, matches,
        categories: includedCategories.map((original) => ({ original, name: categoryNames[original]?.trim() || original })),
        mode: "new", outputName: filename,
      });
      onLog(`TMB: +${result.report.added}, merged=${result.report.merged}, read=${result.report.readChapters}, SHA-1=${result.report.checksum}`);
      downloadBlob(result.blob, filename);
      onBuilt({ ...result, filename, format: "tmb" });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(""); }
  };

  const makeMihon = async () => {
    setBusy("tachibk"); setError(""); setNotice("");
    try {
      const { writeMihonBackup } = await import("@/core/mihon");
      const result = writeMihonBackup(mappedEntries, matches, includedCategories.map((name) => categoryNames[name]?.trim() || name));
      const filename = timestampedFilename("sakurasync", "tachibk");
      downloadBlob(result.blob, filename);
      onLog(`Mihon: ${result.added} тайтлов, ${filename}`);
      setNotice(t("mihonReady", { count: result.added }));
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(""); }
  };

  const disabled = !template || !includedEntries.length || unresolved.length > 0 || Boolean(busy);

  return (
    <section className="workspace-section build-section">
      <div className="section-heading"><div><span className="eyebrow">04 / {t("build")}</span><h1>{t("buildTitle")}</h1><p>{t("buildHint")}</p></div><FileArchive size={36} strokeWidth={1.2} /></div>
      {unresolved.length > 0 && <div className="error-banner">{t("unresolvedWarning")}</div>}
      <TemplatePicker t={t} template={template} onTemplate={onTemplate} onLog={onLog} onRefresh={onRefreshExtensions} refreshing={refreshingExtensions} onRestoreFactory={onRestoreFactory} />
      <div className="build-grid">
        <div className="build-options">
          <fieldset><legend>{t("libraryMode")}</legend><div className="mode-switch">
            <button type="button" className="active" disabled><strong>{t("newLibrary")}</strong><small>{t("newLibraryHint")}</small></button>
          </div></fieldset>
          <div className="build-summary">
            <div><span>{t("selectedTitles")}</span><strong>{matchedCount}</strong></div>
            <div><span>{t("categories")}</span><strong>{includedCategories.length}</strong></div>
            <div><span>{t("notExported")}</span><strong>{includedEntries.length - matchedCount}</strong></div>
          </div>
          <p className="build-note">{t("newWarning")}</p>
        </div>
        <div className="category-editor">
          <div className="category-editor-head"><div><h2>{t("categoryOrder")}</h2><p>{t("categoryHint")}</p></div><button type="button" className="text-button" onClick={() => onSelectedCategories(selectedCategories.length === ordered.length ? [] : ordered)}>{selectedCategories.length === ordered.length ? t("deselectAll") : t("selectAll")}</button></div>
          <div className="category-list">{ordered.map((name, index) => <div className={selectedCategories.includes(name) ? "category-row" : "category-row excluded"} key={name}>
            <label className="category-check"><input type="checkbox" checked={selectedCategories.includes(name)} onChange={() => toggle(name)} /><span className="custom-check">{selectedCategories.includes(name) && <Check size={13} />}</span><span className="sr-only">{t("selected")}</span></label>
            <input value={categoryNames[name] ?? name} aria-label={`${t("category")}: ${name}`} onChange={(event) => onCategoryNames({ ...categoryNames, [name]: event.target.value })} />
            <span className="category-total">{entries.filter((entry) => entry.category === name).length}</span>
            <div className="reorder-buttons"><button type="button" aria-label={`${t("moveUp")}: ${name}`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={16} /></button><button type="button" aria-label={`${t("moveDown")}: ${name}`} disabled={index === ordered.length - 1} onClick={() => move(index, 1)}><ArrowDown size={16} /></button></div>
          </div>)}</div>
        </div>
      </div>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && <div className="success-banner" role="status">{notice}</div>}
      <div className="export-bar">
        <button type="button" className="secondary-button" onClick={onBack} disabled={Boolean(busy)}><ArrowLeft size={16} />{t("previous")}</button>
        <div className="export-actions"><button type="button" className="secondary-button" onClick={() => void makeMihon()} disabled={disabled}><Download size={16} />{t("exportMihon")}</button><button type="button" className="primary-button" onClick={() => void makeTmb()} disabled={disabled}>{busy === "tmb" ? <LoaderCircle className="spin" size={17} /> : <FileArchive size={17} />}{busy === "tmb" ? t("building") : t("buildTmb")}</button></div>
      </div>
    </section>
  );
}
