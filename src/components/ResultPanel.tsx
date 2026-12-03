import { ArrowLeft, Check, CheckCircle2, Download, FileCheck2, RotateCcw, ShieldCheck } from "lucide-react";
import { downloadBlob } from "@/core/download";
import type { Translator } from "@/i18n";
import type { CompletedBuild } from "@/types/workspace";

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(2)} MB`;
}

export function ResultPanel({ t, build, onBack, onRestart }: {
  t: Translator;
  build: CompletedBuild;
  onBack: () => void;
  onRestart: () => void;
}) {
  const report = build.report;
  return (
    <section className="workspace-section result-section">
      <div className="result-hero">
        <div className="result-mark"><Check size={44} strokeWidth={1.4} /></div>
        <span className="eyebrow">05 / {t("result")}</span>
        <h1>{t("resultTitle")}</h1><p>{t("resultHint")}</p>
        <button type="button" className="primary-button download-main" onClick={() => downloadBlob(build.blob, build.filename)}><Download size={19} />{t("downloadAgain")}<span>{build.filename}</span></button>
      </div>
      <div className="verification-grid">
        <div><ShieldCheck size={21} /><span>{t("integrity")}</span><strong>{report.integrity}</strong></div>
        <div><FileCheck2 size={21} /><span>{t("size")}</span><strong>{formatBytes(report.size)}</strong></div>
        <div className="checksum-result"><CheckCircle2 size={21} /><span>{t("checksum")}</span><code>{report.checksum}</code></div>
      </div>
      <div className="result-stats">
        <div><strong>{report.added}</strong><span>{t("added")}</span></div><div><strong>{report.merged}</strong><span>{t("merged")}</span></div>
        <div><strong>{report.readChapters}</strong><span>{t("readChapters")}</span></div><div><strong>{report.skipped}</strong><span>{t("skipped")}</span></div>
      </div>
      <div className="import-instruction"><span className="instruction-index">iOS · Android</span><div><h2>{t("lastCheck")}</h2><p>{t("importInstruction")}</p></div></div>
      <div className="step-footer"><button type="button" className="secondary-button" onClick={onBack}><ArrowLeft size={16} />{t("build")}</button><button type="button" className="text-button" onClick={onRestart}><RotateCcw size={16} />{t("clear")}</button></div>
    </section>
  );
}
