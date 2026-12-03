import { useRef, useState } from "react";
import { AlertCircle, ScanText } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { decideTitleAction, type AiFixes } from "@/core/ai-fix";
import { recognizeScreenshots } from "@/core/ocr-image";
import type { OcrDocument } from "@/core/ocr";
import type { Translator } from "@/i18n";
import { normalizeTitle, type LibraryEntry } from "@contracts/nimbus";

export function SourcePanel({ t, entries, onEntries, onAiFixes, onContinue, onOpenProject, onClear, onLog }: {
  t: Translator;
  entries: LibraryEntry[];
  onEntries: (entries: LibraryEntry[]) => void;
  onAiFixes: (fixes: AiFixes) => void;
  onContinue: () => void;
  onOpenProject: (file: File) => void;
  onClear: () => void;
  onLog: (message: string) => void;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [ocrDocuments, setOcrDocuments] = useState<OcrDocument[]>([]);
  const projectInput = useRef<HTMLInputElement>(null);
  const utils = trpc.useUtils();
  const aiVerifyCard = trpc.nimbus.aiVerifyCard.useMutation();
  const aiVerifyTitle = trpc.nimbus.aiVerifyTitle.useMutation();

  const runOcr = async () => {
    if (!images.length) return;
    setError("");
    try {
      const documents = await recognizeScreenshots(images, (done, total, name) => setBusy(`OCR ${done}/${total}: ${name}`));
      setOcrDocuments((current) => [...current, ...documents]);
      const imported = documents.flatMap((document) => document.entries);
      if (imported.length) {
        const { entries: verified, fixes } = await runAiVerification(imported, documents);
        onEntries(verified);
        if (Object.keys(fixes).length) onAiFixes(fixes);
      }
      else setError(t("noEntries"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy("");
    }
  };

  /**
   * Optional local-AI pass over suspicious (truncated) titles. Only runs when
   * the sidecar is installed and ready; every failure silently keeps the plain
   * OCR result. The AI is suggest-only: every plausible fix is queued for
   * confirmation on the review step, nothing is applied silently.
   */
  const runAiVerification = async (incoming: LibraryEntry[], documents: OcrDocument[]): Promise<{ entries: LibraryEntry[]; fixes: AiFixes }> => {
    const fixes: AiFixes = {};
    try {
      const status = await utils.nimbus.aiStatus.fetch();
      if (status.state !== "ready") return { entries: incoming, fixes };
      const cropIndex = new Map<string, string>();
      for (const document of documents) {
        for (const [normalized, crop] of Object.entries(document.aiCrops || {})) if (!cropIndex.has(normalized)) cropIndex.set(normalized, crop);
      }
      const suspicious = incoming.filter((entry) => entry.truncated);
      if (!suspicious.length) return { entries: incoming, fixes };
      let done = 0;
      for (const entry of suspicious) {
        done += 1;
        setBusy(`${t("aiChecking")} ${done}/${suspicious.length}: ${entry.title}`);
        try {
          const crop = cropIndex.get(normalizeTitle(entry.title));
          let suggestion = "";
          let via: "text" | "vision" = "text";
          if (crop) {
            const verdict = await aiVerifyCard.mutateAsync({ image: crop });
            if (verdict.readable && verdict.title) { suggestion = verdict.title; via = "vision"; }
          } else {
            const verdict = await aiVerifyTitle.mutateAsync({ title: entry.title });
            if (verdict.action === "fix") suggestion = verdict.title;
          }
          if (!suggestion) continue;
          const action = decideTitleAction(entry.title, suggestion);
          if (action.type === "suggest") fixes[entry.id] = { title: action.title, via };
        } catch (reason) {
          onLog(`AI: ${reason instanceof Error ? reason.message : String(reason)}`);
        }
      }
      return { entries: incoming, fixes };
    } catch {
      return { entries: incoming, fixes };
    }
  };

  return (
    <section className="workspace-section">
      <div className="section-heading">
        <div><span className="eyebrow">01 / {t("sources")}</span><h1>{t("sourcesTitle")}</h1><p>{t("sourcesHint")}</p></div>
        <div className="heading-actions">
          <button type="button" className="text-button" onClick={() => projectInput.current?.click()}>{t("openProject")}</button>
          <input ref={projectInput} className="sr-only" type="file" accept=".sakurasync,.nimbus,.json" onChange={(event) => { const file = event.target.files?.[0]; if (file) onOpenProject(file); event.target.value = ""; }} />
          {entries.length > 0 && <button type="button" className="text-button danger-text" onClick={onClear}>{t("clear")}</button>}
        </div>
      </div>

      <div className="input-stack">
        <p className="text-sm text-muted-foreground">{t("screenshotsHint")}</p>
        <label className="file-picker picker-large"><ScanText size={26} strokeWidth={1.6} />
          <div className="picker-text"><strong>{t("dropScreenshots")}</strong><span>{images.length ? t("filesChosen", { count: images.length }) : t("noFileChosen")}</span></div>
          <input className="sr-only" type="file" accept="image/*" multiple onChange={(event) => setImages([...(event.target.files || [])])} />
        </label>
        <button type="button" className="primary-button self-start" disabled={!images.length || Boolean(busy)} onClick={() => void runOcr()}>{t("recognize")}</button>
        {busy && <div className="inline-status" role="status"><span className="status-pulse" />{busy}</div>}
        {error && <div className="error-banner" role="alert"><AlertCircle size={18} /><span>{error}</span></div>}
        {ocrDocuments.map((document) => <article className="ocr-document" key={document.id}>
          <img src={document.previewUrl} alt={document.name} />
          <div><strong>{document.name}</strong><p>{document.entries.length} · {t("titles")}</p><pre>{document.text || "—"}</pre></div>
        </article>)}
      </div>

      <div className="aside-actions flow-actions">
        <div className="import-summary"><span>{t("imported")}</span><strong>{entries.length}</strong></div>
        <button type="button" className="primary-button" disabled={!entries.length} onClick={onContinue}>{t("continue")}</button>
      </div>
    </section>
  );
}
