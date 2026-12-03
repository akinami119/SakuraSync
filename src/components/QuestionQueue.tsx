import { AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, Scissors } from "lucide-react";
import { hasLargeDiscrepancy, isMatchReady, type LibraryEntry, type MatchResult, type ProgressStrategy } from "@contracts/nimbus";
import type { Translator } from "@/i18n";

export function QuestionQueue({ t, entries, matches, onMatch, onBack, onNext }: {
  t: Translator;
  entries: LibraryEntry[];
  matches: Record<string, MatchResult>;
  onMatch: (entryId: string, match: MatchResult) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  // The queue is every selected match that is not ready for the build step:
  // either the candidate was never confirmed (truncated "…" OCR titles and
  // non-exact matches) or the chapter list needs a progress decision.
  const questions = entries.filter((entry) => {
    const match = matches[entry.id];
    return Boolean(match?.selected) && !isMatchReady(entry, match);
  });

  const setStrategy = (entry: LibraryEntry, strategy: ProgressStrategy) => {
    const match = matches[entry.id];
    if (match) onMatch(entry.id, { ...match, strategy, resolved: false });
  };

  return (
    <section className="workspace-section question-section">
      <div className="section-heading">
        <div><span className="eyebrow">03 / {t("questions")}</span><h1>{t("questionsTitle")}</h1><p>{t("questionsHint")}</p></div>
        <div className="question-count"><strong>{questions.length}</strong><span>{t("remaining")}</span></div>
      </div>

      {!questions.length ? (
        <div className="empty-state success-state"><CheckCircle2 size={30} /><strong>{t("noQuestions")}</strong><p>{t("noQuestionsHint")}</p></div>
      ) : (
        <div className="question-list">
          {questions.map((entry, index) => {
            const match = matches[entry.id];
            const manga = match?.selected;
            if (!match || !manga) return null;
            const needsConfirm = !match.confirmed;
            const discrepancy = hasLargeDiscrepancy(entry, manga);
            const needsResolve = discrepancy && !match.resolved;
            const done = isMatchReady(entry, match);
            return (
              <article className={done ? "question-card resolved-card" : "question-card"} key={entry.id}>
                <div className="question-card-head">
                  <span className="question-number">{String(index + 1).padStart(2, "0")}</span>
                  <div><h2>{entry.title}</h2><p>{entry.category}</p></div>
                  {done && <span className="resolved-badge"><Check size={15} />{t("resolved")}</span>}
                </div>
                {needsConfirm && entry.truncated && <p className="truncated-note"><Scissors size={14} />{t("truncatedNote")}</p>}
                {needsConfirm && !entry.truncated && <p className="truncated-note">{t("confirmHint")}</p>}
                {discrepancy && (
                  <div className="discrepancy-numbers">
                    <div><span>{t("yourProgress")}</span><strong>{entry.read} <small>/ {entry.total || "—"}</small></strong></div>
                    <AlertTriangle size={20} />
                    <div><span>{t("availableNow")}</span><strong>{manga.chapters.length} <small>{t("chaptersShort")}</small></strong></div>
                  </div>
                )}
                {needsResolve && (
                  <div className="strategy-grid" role="radiogroup" aria-label={`${t("progress")}: ${entry.title}`}>
                    {(["firstN", "byNumbers", "allRead", "skip"] as ProgressStrategy[]).map((strategy) => (
                      <label className={match.strategy === strategy ? "strategy-option active" : "strategy-option"} key={strategy}>
                        <input type="radio" name={`strategy-${entry.id}`} checked={match.strategy === strategy} onChange={() => setStrategy(entry, strategy)} />
                        <span><strong>{t(strategy)}</strong><small>{t(`${strategy}Hint`)}</small></span>
                      </label>
                    ))}
                  </div>
                )}
                <div className="question-actions">
                  {match.candidates.length > 1 && <label className="candidate-select"><span>{t("chooseOther")}</span><select value={manga.id} onChange={(event) => {
                    const selected = match.candidates.find((candidate) => candidate.id === event.target.value);
                    // Switching the candidate always clears the confirmation:
                    // the new manga still has to be approved explicitly.
                    if (selected) onMatch(entry.id, { ...match, selected, status: "manual", resolved: false, confirmed: false });
                  }}>{match.candidates.map((candidate) => <option value={candidate.id} key={`${candidate.source}-${candidate.id}`}>{candidate.source} · {candidate.title} · {candidate.chapters.length}</option>)}</select></label>}
                  {needsConfirm && !needsResolve && (
                    <button type="button" className="primary-button" onClick={() => onMatch(entry.id, { ...match, confirmed: true, resolved: true })}><Check size={16} />{t("confirm")}</button>
                  )}
                  {needsResolve && (
                    <button type="button" className="primary-button" disabled={match.resolved} onClick={() => onMatch(entry.id, { ...match, resolved: true, confirmed: true })}><Check size={16} />{match.resolved ? t("resolved") : t("resolve")}</button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
      <div className="step-footer"><button type="button" className="secondary-button" onClick={onBack}><ArrowLeft size={16} />{t("previous")}</button><button type="button" className="primary-button" disabled={questions.length > 0} onClick={onNext}>{t("next")}<ArrowRight size={16} /></button></div>
      {questions.length > 0 && <p className="footer-warning">{t("unresolvedWarning")}</p>}
    </section>
  );
}
