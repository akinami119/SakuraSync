import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Info, Settings2 } from "lucide-react";
import { AsciiEclipse } from "@/components/AsciiEclipse";
import { BuildPanel } from "@/components/BuildPanel";
import { SakuraTree } from "@/components/SakuraTree";
import { Petals } from "@/components/Petals";
import { GuideOverlay } from "@/components/GuideOverlay";
import { QuestionQueue } from "@/components/QuestionQueue";
import { ResultPanel } from "@/components/ResultPanel";
import { ReviewTable } from "@/components/ReviewTable";
import { SettingsDialog } from "@/components/SettingsDialog";
import { SourcePanel } from "@/components/SourcePanel";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { mergeLibraries } from "@/core/merge";
import { deserializeProject } from "@/core/project";
import { clearLocalProject, loadLocalProject, saveLocalProject } from "@/core/storage";
import { translate } from "@/i18n";
import { trpc, trpcClient } from "@/providers/trpc";
import { emptyWorkspace, type CompletedBuild, type Language, type Theme, type WorkspaceState } from "@/types/workspace";
import { DEFAULT_CATEGORY, isMatchReady, sortCategories, type BackupSummary, type LibraryEntry, type MatchResult } from "@contracts/nimbus";

function storedPreference<T extends string>(key: string, fallback: T): T {
  try {
    return (localStorage.getItem(key) as T | null) || (localStorage.getItem(key.replace(/^sakurasync-/, "nimbus-")) as T | null) || fallback;
  } catch { return fallback; }
}

function normalizedWorkspace(state: WorkspaceState): WorkspaceState {
  const categories = sortCategories(state.entries.map((entry) => entry.category || DEFAULT_CATEGORY));
  return {
    ...emptyWorkspace,
    ...state,
    categoryOrder: [...(state.categoryOrder || []).filter((name) => categories.includes(name)), ...categories.filter((name) => !(state.categoryOrder || []).includes(name))],
    selectedCategories: Array.isArray(state.selectedCategories) ? state.selectedCategories : categories,
  };
}

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** A flow section that covers itself with a Telegram-style spoiler veil once
 * its step is finished; a click on the veil reveals the content again. */
function CoveredSection({ id, covered, onReveal, t, children }: {
  id: string;
  covered: boolean;
  onReveal: (id: string) => void;
  t: (key: string) => string;
  children: React.ReactNode;
}) {
  return <div id={id} className={`flow-section${covered ? " covered" : ""}`}>
    {children}
    {covered && <button type="button" className="section-cover" onClick={() => onReveal(id)} aria-label={t("spoilerTap")}>
      <span className="section-cover-badge"><Check size={13} />{t("sectionDone")}</span>
      <span className="section-cover-hint">{t("spoilerTap")}</span>
    </button>}
  </div>;
}

export default function Home() {
  const [language, setLanguage] = useState<Language>(() => storedPreference("sakurasync-language", "ru"));
  const [theme, setTheme] = useState<Theme>(() => storedPreference("sakurasync-theme", "dark"));
  const [showNsfw, setShowNsfw] = useState(() => storedPreference<string>("sakurasync-nsfw", "false") === "true");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [petalBurst, setPetalBurst] = useState(0);
  const [revealed, setRevealed] = useState<string[]>([]);
  const [questionsDone, setQuestionsDone] = useState(false);
  const [state, setState] = useState<WorkspaceState>(emptyWorkspace);
  const [template, setTemplate] = useState<BackupSummary>();
  const [refreshingExtensions, setRefreshingExtensions] = useState(false);
  const [completed, setCompleted] = useState<CompletedBuild>();
  const [matching, setMatching] = useState(false);
  const [matchProgress, setMatchProgress] = useState({ done: 0, total: 0 });
  const [, setLogs] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [hydrated, setHydrated] = useState(false);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error">("saved");
  const cancelMatching = useRef(false);
  const resolveSenkuro = trpc.nimbus.resolveSenkuro.useMutation();
  const t = useCallback((key: string, variables?: Record<string, string | number>) => translate(language, key, variables), [language]);

  const log = useCallback((message: string) => {
    setLogs((current) => [...current.slice(-199), `${new Date().toISOString()} ${message}`]);
  }, []);

  const loadFactoryTemplate = useCallback(async (): Promise<BackupSummary> => {
    const { readTmb } = await import("@/core/tmb");
    return readTmb(await fetch("/factory-template.tmb").then((response) => {
      if (!response.ok) throw new Error("factory-template.tmb");
      return response.arrayBuffer();
    }), "factory-template.tmb");
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const stored = await loadLocalProject();
        const { readTmb } = await import("@/core/tmb");
        let restoredTemplate: BackupSummary | undefined;
        if (active && stored) {
          setState(normalizedWorkspace(stored.state as WorkspaceState));
          if (stored.template) restoredTemplate = await readTmb(stored.template, stored.templateName || "project.tmb");
          setNotice(t("restored"));
        }
        // The factory template keeps matching and export working out of the box;
        // a stored template always takes precedence over it.
        if (!restoredTemplate) restoredTemplate = await loadFactoryTemplate();
        setTemplate(restoredTemplate);
      } catch (reason) {
        if (active) {
          setNotice(reason instanceof Error ? reason.message : t("restoreFailed"));
          log(`${t("restoreFailed")}: ${reason instanceof Error ? reason.message : String(reason)}`);
        }
      } finally { if (active) setHydrated(true); }
    })();
    return () => { active = false; };
    // Restoration must run once; the current language is only used for messages.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    setSaveState("saving");
    const timer = window.setTimeout(() => {
      void saveLocalProject({ state, template: template?.buffer, templateName: template?.name, updatedAt: Date.now() })
        .then(() => setSaveState("saved"))
        .catch(() => setSaveState("error"));
    }, 450);
    return () => window.clearTimeout(timer);
  }, [state, template, hydrated]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && media.matches);
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = dark ? "dark" : "light";
    };
    apply();
    media.addEventListener("change", apply);
    try { localStorage.setItem("sakurasync-theme", theme); } catch { /* storage is optional */ }
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = language;
    try { localStorage.setItem("sakurasync-language", language); } catch { /* storage is optional */ }
  }, [language]);

  useEffect(() => {
    try { localStorage.setItem("sakurasync-nsfw", String(showNsfw)); } catch { /* storage is optional */ }
  }, [showNsfw]);

  // Self-healing: the template must never vanish. If it became undefined
  // (a cleared project, a failed refresh, an old save), restore the factory one.
  useEffect(() => {
    if (!hydrated || template) return;
    void loadFactoryTemplate().then(setTemplate).catch((reason) => {
      log(`factory template: ${reason instanceof Error ? reason.message : String(reason)}`);
    });
  }, [hydrated, template, loadFactoryTemplate, log]);

  useEffect(() => () => { cancelMatching.current = true; }, []);

  const addEntries = (incoming: LibraryEntry[]) => {
    if (!incoming.length) return;
    setState((current) => {
      const entries = mergeLibraries([current.entries, incoming]);
      const categories = sortCategories(entries.map((entry) => entry.category || DEFAULT_CATEGORY));
      return {
        ...current,
        entries,
        categoryOrder: [...current.categoryOrder.filter((name) => categories.includes(name)), ...categories.filter((name) => !current.categoryOrder.includes(name))],
        selectedCategories: [...current.selectedCategories.filter((name) => categories.includes(name)), ...categories.filter((name) => !current.selectedCategories.includes(name) && !current.categoryOrder.includes(name))],
      };
    });
    setCompleted(undefined);
    log(`${t("imported")}: ${incoming.length}`);
  };

  const updateEntry = (entry: LibraryEntry) => {
    setState((current) => {
      const previous = current.entries.find((item) => item.id === entry.id);
      const matches = { ...current.matches };
      const aiFixes = { ...current.aiFixes };
      if (previous?.title !== entry.title) { delete matches[entry.id]; delete aiFixes[entry.id]; }
      else if (previous && (previous.read !== entry.read || previous.total !== entry.total) && matches[entry.id]) matches[entry.id] = { ...matches[entry.id], resolved: false };
      const entries = current.entries.map((item) => item.id === entry.id ? entry : item);
      const categories = sortCategories(entries.map((item) => item.category || DEFAULT_CATEGORY));
      const newCategories = categories.filter((name) => !current.categoryOrder.includes(name));
      return { ...current, entries, matches, aiFixes,
        categoryOrder: [...current.categoryOrder.filter((name) => categories.includes(name)), ...newCategories],
        selectedCategories: [...current.selectedCategories.filter((name) => categories.includes(name)), ...newCategories],
      };
    });
    setCompleted(undefined);
  };

  const moveCategory = (from: string, to: string) => {
    setState((current) => {
      const entries = current.entries.map((item) => item.category === from ? { ...item, category: to } : item);
      const categories = sortCategories(entries.map((item) => item.category || DEFAULT_CATEGORY));
      const newCategories = categories.filter((name) => !current.categoryOrder.includes(name));
      return { ...current, entries,
        categoryOrder: [...current.categoryOrder.filter((name) => categories.includes(name)), ...newCategories],
        selectedCategories: [...current.selectedCategories.filter((name) => categories.includes(name)), ...newCategories],
      };
    });
    setCompleted(undefined);
    log(`${from} → ${to}`);
  };

  const applyAiFix = (entryId: string) => {
    setState((current) => {
      const fix = current.aiFixes[entryId];
      if (!fix) return current;
      const entries = current.entries.map((item) => item.id === entryId ? { ...item, title: fix.title, truncated: false } : item);
      const matches = { ...current.matches };
      // A renamed title invalidates the old match candidates.
      delete matches[entryId];
      const aiFixes = { ...current.aiFixes };
      delete aiFixes[entryId];
      return { ...current, entries, matches, aiFixes };
    });
    setCompleted(undefined);
    log(`${t("aiApplied")}`);
  };

  const dismissAiFix = (entryId: string) => {
    setState((current) => {
      const aiFixes = { ...current.aiFixes };
      delete aiFixes[entryId];
      return { ...current, aiFixes };
    });
  };

  const updateMatch = (entryId: string, match: MatchResult) => {
    setState((current) => ({ ...current, matches: { ...current.matches, [entryId]: match } }));
    setCompleted(undefined);
  };

  const startMatching = async () => {
    const source = template?.sources.find((item) => item.name === "Senkuro" && item.installed && /^\d+$/.test(item.id));
    if (!source) { setNotice(t("noSources")); return; }
    cancelMatching.current = false;
    setMatching(true);
    setNotice("");
    setMatchProgress({ done: 0, total: state.entries.length });
    setState((current) => ({ ...current, matches: {} }));
    const results: Record<string, MatchResult> = {};
    for (let index = 0; index < state.entries.length; index += 1) {
      if (cancelMatching.current) break;
      const entry = state.entries[index];
      try {
        const result = await resolveSenkuro.mutateAsync({ entry, sourceId: source.id });
        if (cancelMatching.current) break;
        results[entry.id] = result;
        updateMatch(entry.id, result);
        if (result.status === "error") log(`${entry.title}: ${result.error || t("errors")}`);
      } catch (reason) {
        if (!cancelMatching.current) updateMatch(entry.id, { entryId: entry.id, status: "error", candidates: [], strategy: entry.readChapters.length ? "byNumbers" : "firstN", resolved: false, error: reason instanceof Error ? reason.message : String(reason) });
      }
      setMatchProgress({ done: index + 1, total: state.entries.length });
    }
    setMatching(false);
    if (!cancelMatching.current) {
      const ready = state.entries.filter((entry) => Boolean(results[entry.id]?.selected) && isMatchReady(entry, results[entry.id])).length;
      const review = state.entries.length - ready;
      setNotice(review ? t("matchSummary", { ready, review }) : t("matchSummaryAll", { ready }));
    }
  };

  const stopMatching = () => { cancelMatching.current = true; setMatching(false); };

  const openProject = async (file: File) => {
    setNotice("");
    try {
      const project = deserializeProject(await file.text());
      const nextState = normalizedWorkspace(project.state);
      let nextTemplate: BackupSummary | undefined = template;
      if (project.template) {
        const { readTmb } = await import("@/core/tmb");
        nextTemplate = await readTmb(project.template, project.templateName || "project.tmb");
      }
      cancelMatching.current = true;
      setMatching(false);
      setState(nextState);
      setTemplate(nextTemplate);
      setCompleted(undefined);
      setNotice(t("projectLoaded"));
      if (nextState.entries.length) window.setTimeout(() => scrollToSection("sec-review"), 100);
    } catch (reason) { setNotice(reason instanceof Error ? reason.message : String(reason)); }
  };

  const clear = async () => {
    if (state.entries.length && !window.confirm(t("confirmClear"))) return;
    cancelMatching.current = true;
    setMatching(false);
    setState(emptyWorkspace);
    setTemplate(undefined);
    setCompleted(undefined);
    setNotice("");
    setRevealed([]);
    setQuestionsDone(false);
    await clearLocalProject();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const refreshExtensions = async () => {
    if (!template || refreshingExtensions) return;
    setRefreshingExtensions(true);
    setNotice("");
    try {
      const catalog = await trpcClient.nimbus.keiyoushiExtensions.query();
      const { refreshTemplateExtensions } = await import("@/core/tmb");
      const result = await refreshTemplateExtensions(template, catalog.extensions);
      setTemplate(result.template);
      setNotice(t("refreshedSources", { updated: result.updated, added: result.added, removed: result.removed }));
      log(`keiyoushi: updated=${result.updated}, added=${result.added}, removed=${result.removed}, cache=${catalog.cachedAt}`);
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : t("refreshFailed"));
    } finally {
      setRefreshingExtensions(false);
    }
  };

  const hasMatches = Object.keys(state.matches).length > 0;

  const toggleGuide = () => {
    setGuideOpen((current) => {
      if (!current) {
        setPetalBurst(Date.now());
        window.setTimeout(() => setPetalBurst(0), 4200);
      }
      return !current;
    });
  };

  const reveal = (id: string) => setRevealed((current) => (current.includes(id) ? current : [...current, id]));
  const covered = (id: string, done: boolean) => done && !revealed.includes(id);

  return (
    <div className="sakura-app">
      <header className="app-header">
        <button type="button" className="brand" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} aria-label="SakuraSync"><SakuraTree /><span><strong>SAKURASYNC</strong><small>{t("appTagline")}</small></span></button>
        <div className="header-right"><span className={`save-indicator ${saveState}`}><i />{saveState === "saving" ? t("working") : t("localSaved")}</span><button type="button" className="settings-button" onClick={() => setInfoOpen(true)} aria-label={t("info")}><Info size={19} /><span>{t("info")}</span></button><button type="button" className="settings-button" onClick={() => setSettingsOpen(true)} aria-label={t("settings")}><Settings2 size={19} /><span>{t("settings")}</span></button></div>
      </header>

      <main className="app-main">
        <div className="ambient-art"><AsciiEclipse active={Boolean(state.entries.length)} /></div>
        {notice && <button type="button" className="global-notice" onClick={() => setNotice("")} role="status"><span>{notice}</span><b>×</b></button>}

        <div className={`guide-collapsible${guideOpen ? " open" : ""}`} id="guide">
          <button type="button" className="guide-toggle" onClick={toggleGuide} aria-expanded={guideOpen} aria-controls="guide-strip">
            <span>{t("howItWorks")}</span><ChevronDown size={16} className="guide-toggle-icon" />
          </button>
          <div className="guide-strip-wrap">
            <div className="guide-strip" id="guide-strip" role="note" aria-label={t("howItWorks")}>
              {[1, 2, 3, 4, 5].map((page) => <div className="guide-card" key={page}>
                <span className="guide-card-index">{String(page).padStart(2, "0")}</span>
                <div><strong>{t(`g${page}t`)}</strong><p>{t(`g${page}d`)}</p></div>
              </div>)}
            </div>
          </div>
        </div>

        <CoveredSection id="sec-sources" covered={covered("sec-sources", state.entries.length > 0)} onReveal={reveal} t={t}>
          <SourcePanel t={t} entries={state.entries} onEntries={addEntries} onAiFixes={(fixes) => setState((current) => ({ ...current, aiFixes: { ...current.aiFixes, ...fixes } }))} onContinue={() => scrollToSection("sec-review")} onOpenProject={(file) => void openProject(file)} onClear={() => void clear()} onLog={log} />
        </CoveredSection>

        {state.entries.length > 0 && <CoveredSection id="sec-review" covered={covered("sec-review", hasMatches)} onReveal={reveal} t={t}>
          <ReviewTable t={t} entries={state.entries} matches={state.matches} aiFixes={state.aiFixes} template={template} onTemplate={(value) => { setTemplate(value); setCompleted(undefined); }} onEntry={updateEntry} onMatch={updateMatch} onBulkCategory={moveCategory} onApplyAiFix={applyAiFix} onDismissAiFix={dismissAiFix} onStartMatch={() => void startMatching()} onStopMatch={stopMatching} onNext={() => scrollToSection("sec-questions")} matching={matching} matchProgress={matchProgress} showNsfw={showNsfw} onLog={log} onRefreshExtensions={() => void refreshExtensions()} refreshingExtensions={refreshingExtensions} onRestoreFactory={() => void loadFactoryTemplate().then(setTemplate)} />
        </CoveredSection>}

        {hasMatches && <CoveredSection id="sec-questions" covered={covered("sec-questions", questionsDone)} onReveal={reveal} t={t}>
          <QuestionQueue t={t} entries={state.entries} matches={state.matches} onMatch={updateMatch} onBack={() => scrollToSection("sec-review")} onNext={() => { setQuestionsDone(true); scrollToSection("sec-build"); }} />
        </CoveredSection>}

        {hasMatches && <CoveredSection id="sec-build" covered={covered("sec-build", Boolean(completed))} onReveal={reveal} t={t}>
          <BuildPanel t={t} entries={state.entries} matches={state.matches} template={template} onTemplate={(value) => { setTemplate(value); setCompleted(undefined); }} mode={state.mode} onMode={(mode) => setState((current) => ({ ...current, mode }))} categoryNames={state.categoryNames} onCategoryNames={(categoryNames) => setState((current) => ({ ...current, categoryNames }))} categoryOrder={state.categoryOrder} onCategoryOrder={(categoryOrder) => setState((current) => ({ ...current, categoryOrder }))} selectedCategories={state.selectedCategories} onSelectedCategories={(selectedCategories) => setState((current) => ({ ...current, selectedCategories }))} onBuilt={(build) => { setCompleted(build); window.setTimeout(() => scrollToSection("sec-result"), 100); }} onBack={() => scrollToSection("sec-questions")} onLog={log} onRefreshExtensions={() => void refreshExtensions()} refreshingExtensions={refreshingExtensions} onRestoreFactory={() => void loadFactoryTemplate().then(setTemplate)} />
        </CoveredSection>}

        {completed && <div id="sec-result" className="flow-section">
          <ResultPanel t={t} build={completed} onBack={() => scrollToSection("sec-build")} onRestart={() => void clear()} />
        </div>}
      </main>
      <Petals burst={petalBurst} />
      <GuideOverlay t={t} />
      <footer className="app-footer">
        <span className="build-stamp" title={t("spoilerHover")}>SAKURASYNC / 2026 · сборка {typeof __BUILD_ID__ !== "undefined" ? __BUILD_ID__ : "dev"}</span>
      </footer>
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} t={t} language={language} onLanguage={setLanguage} theme={theme} onTheme={setTheme} nsfwCovers={showNsfw} onNsfwCovers={setShowNsfw} />
      <Dialog open={infoOpen} onOpenChange={setInfoOpen}>
        <DialogContent className="settings-dialog">
          <DialogHeader><DialogTitle>{t("info")}</DialogTitle></DialogHeader>
          <p className="text-sm leading-6 text-muted-foreground">{t("about")}</p>
        </DialogContent>
      </Dialog>
    </div>
  );
}
