import { useRef, useState } from "react";
import { Check, RefreshCw, Upload } from "lucide-react";
import type { Translator } from "@/i18n";
import type { BackupSummary } from "@contracts/nimbus";

export function TemplatePicker({ t, template, onTemplate, onLog, onRefresh, refreshing, onRestoreFactory }: {
  t: Translator;
  template?: BackupSummary;
  onTemplate: (template: BackupSummary) => void;
  onLog: (message: string) => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  onRestoreFactory?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");

  const load = async (file: File) => {
    setError("");
    try {
      const buffer = await file.arrayBuffer();
      const { readTmb } = await import("@/core/tmb");
      const summary = await readTmb(buffer, file.name);
      onTemplate(summary);
      onLog(`TMB ${file.name}: ${summary.sources.length} источников, checksum=${summary.checksumValid}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return (
    <div className="template-picker">
      <div className="template-bar">
        {template ? <>
          <Check size={18} />
          <div className="template-bar-info"><strong className="break-words">{template.name}</strong><span>{template.sources.filter((source) => source.installed && source.id !== "0").length} · {t("sources")}</span></div>
          {!template.checksumValid && <span className="warning-text">{t("checksumWarning")}</span>}
          {onRefresh && <button type="button" className="text-button" onClick={onRefresh} disabled={Boolean(refreshing)}><RefreshCw size={14} className={refreshing ? "spin" : ""} />{refreshing ? t("refreshing") : t("refreshSources")}</button>}
          {onRestoreFactory && template.name !== "factory-template.tmb" && <button type="button" className="text-button" onClick={onRestoreFactory}>{t("restoreFactory")}</button>}
          <button type="button" className="text-button" onClick={() => input.current?.click()}>{t("replaceTemplate")}</button>
        </> : <>
          <Upload size={18} />
          <div className="template-bar-info"><strong>{t("templateTitle")}</strong><span>{t("templateHint")}</span></div>
          <button type="button" className="secondary-button" onClick={() => input.current?.click()}>{t("uploadTemplate")}</button>
        </>}
        <input ref={input} className="sr-only" type="file" accept=".tmb" onChange={(event) => { const file = event.target.files?.[0]; if (file) void load(file); event.target.value = ""; }} />
      </div>
      {template && !template.sources.some((source) => source.name === "Senkuro" && source.installed) && <div className="error-banner" role="alert">{t("noSenkuroWarning")}</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}
    </div>
  );
}
