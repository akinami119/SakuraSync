import { useState } from "react";
import { Cpu, LoaderCircle, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Translator } from "@/i18n";
import { trpc } from "@/providers/trpc";
import type { Language, Theme } from "@/types/workspace";

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} ГБ`;
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} МБ`;
  return `${Math.round(bytes / 1024)} КБ`;
}

function AiSection({ t }: { t: Translator }) {
  const status = trpc.nimbus.aiStatus.useQuery(undefined, { refetchInterval: 2000 });
  const install = trpc.nimbus.aiInstall.useMutation({ onSuccess: () => void status.refetch() });
  const remove = trpc.nimbus.aiRemove.useMutation({ onSuccess: () => void status.refetch() });
  const stop = trpc.nimbus.aiStop.useMutation({ onSuccess: () => void status.refetch() });
  const data = status.data;
  if (!data) return null;
  const installing = data.state === "downloading" || data.state === "starting" || install.isPending;
  const percent = data.download?.total ? Math.round((data.download.done / data.download.total) * 100) : undefined;
  return <div className="settings-row ai-settings-row">
    <div className="ai-settings-info">
      <span className="flex items-center gap-2"><Cpu size={15} />{t("aiTitle")}</span>
      <small>{t("aiHint")}</small>
      {data.error && <small className="danger-text">{data.error}</small>}
      {data.download && <small>{t("aiDownloading", { file: data.download.file, percent: percent ?? "…" })}</small>}
      {data.download && <div className="ai-progress" role="progressbar" aria-valuenow={percent}><div style={{ transform: `scaleX(${(percent ?? 0) / 100})` }} /></div>}
      {data.state === "ready" && <small>{t("aiReadyNote", { size: formatBytes(data.installedBytes) })}</small>}
    </div>
    <div className="ai-settings-actions">
      {data.state !== "ready" && <button type="button" className="secondary-button" disabled={installing || Boolean(data.unsupported)} onClick={() => install.mutate()}>
        {installing ? <LoaderCircle className="spin" size={15} /> : null}{t("aiInstall")}
      </button>}
      {data.state === "ready" && <>
        <button type="button" className="secondary-button" disabled={stop.isPending} onClick={() => stop.mutate()}>{data.serverRunning ? t("aiStop") : t("aiLoaded")}</button>
        <button type="button" className="secondary-button danger-text" disabled={remove.isPending} onClick={() => remove.mutate()}><Trash2 size={14} />{t("aiRemove")}</button>
      </>}
    </div>
  </div>;
}

export function SettingsDialog({ open, onOpenChange, t, language, onLanguage, theme, onTheme, nsfwCovers, onNsfwCovers }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  t: Translator;
  language: Language;
  onLanguage: (language: Language) => void;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  nsfwCovers: boolean;
  onNsfwCovers: (value: boolean) => void;
}) {
  const [agePrompt, setAgePrompt] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="settings-dialog">
        <DialogHeader>
          <DialogTitle>{t("settings")}</DialogTitle>
          <DialogDescription>{t("localSaved")}</DialogDescription>
        </DialogHeader>
        <div className="settings-row"><span>{t("language")}</span><div className="segmented" role="group" aria-label={t("language")}>
          <button type="button" className={language === "ru" ? "active" : ""} onClick={() => onLanguage("ru")}>RU</button>
          <button type="button" className={language === "en" ? "active" : ""} onClick={() => onLanguage("en")}>EN</button>
        </div></div>
        <div className="settings-row"><span>{t("theme")}</span><div className="segmented" role="group" aria-label={t("theme")}>
          {(["dark", "light", "system"] as Theme[]).map((value) => <button type="button" key={value} className={theme === value ? "active" : ""} onClick={() => onTheme(value)}>{t(value)}</button>)}
        </div></div>
        <label className="settings-row cursor-pointer"><span>{t("nsfwCovers")}</span><input type="checkbox" className="switch-input" checked={nsfwCovers} onChange={(event) => {
          if (event.target.checked) setAgePrompt(true);
          else onNsfwCovers(false);
        }} /></label>
        {agePrompt && <div className="age-confirm" role="alertdialog" aria-label={t("ageConfirmTitle")}>
          <strong>{t("ageConfirmTitle")}</strong>
          <small>{t("ageConfirmHint")}</small>
          <div className="age-confirm-actions">
            <button type="button" className="primary-button" onClick={() => { setAgePrompt(false); onNsfwCovers(true); }}>{t("ageYes")}</button>
            <button type="button" className="secondary-button" onClick={() => window.location.reload()}>{t("ageNo")}</button>
          </div>
        </div>}
        <AiSection t={t} />
      </DialogContent>
    </Dialog>
  );
}
