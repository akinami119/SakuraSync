import { useEffect, useState } from "react";
import { SakuraTree } from "@/components/SakuraTree";
import type { Translator } from "@/i18n";

/** Welcome guide that slides in once per browser session on app start. */
export function GuideOverlay({ t }: { t: Translator }) {
  const [open, setOpen] = useState(() => {
    try { return sessionStorage.getItem("sakurasync-guided") !== "true"; } catch { return true; }
  });
  const [closing, setClosing] = useState(false);

  const close = () => {
    setClosing(true);
    try { sessionStorage.setItem("sakurasync-guided", "true"); } catch { /* optional */ }
    window.setTimeout(() => setOpen(false), 420);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  return (
    <div className={`guide-overlay${closing ? " closing" : ""}`} role="dialog" aria-modal="true" aria-label={t("howItWorks")} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="guide-panel">
        <div className="guide-panel-art"><SakuraTree /></div>
        <span className="guide-panel-eyebrow">SakuraSync</span>
        <h2>{t("howItWorks")}</h2>
        <ol className="guide-steps">
          {[1, 2, 3, 4, 5].map((page) => <li key={page} style={{ animationDelay: `${120 + page * 90}ms` }}>
            <span className="guide-step-index">{String(page).padStart(2, "0")}</span>
            <div><strong>{t(`g${page}t`)}</strong><p>{t(`g${page}d`)}</p></div>
          </li>)}
        </ol>
        <button type="button" className="primary-button guide-start" onClick={close}>{t("guideStart")}</button>
      </div>
    </div>
  );
}
