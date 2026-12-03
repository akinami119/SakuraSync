import type { WorkspaceState } from "@/types/workspace";
import type { MatchResult } from "@contracts/nimbus";

export function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBuffer(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

export function serializeProject(state: WorkspaceState, template?: ArrayBuffer, templateName?: string): string {
  return JSON.stringify({
    format: "sakurasync-project", version: 1, savedAt: new Date().toISOString(),
    state, templateName, template: template ? bufferToBase64(template) : undefined,
  }, null, 2);
}

export function deserializeProject(text: string): { state: WorkspaceState; template?: ArrayBuffer; templateName?: string } {
  const parsed = JSON.parse(text) as { format?: string; state?: WorkspaceState; template?: string; templateName?: string };
  const supported = parsed.format === "sakurasync-project" || parsed.format === "nimbus-project";
  if (!supported || parsed.state?.version !== 1 || !Array.isArray(parsed.state.entries)) {
    throw new Error("Это не проект SakuraSync поддерживаемой версии.");
  }
  return {
    state: parsed.state,
    template: parsed.template ? base64ToBuffer(parsed.template) : undefined,
    templateName: parsed.templateName,
  };
}

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

export function createReportCsv(state: WorkspaceState): string {
  const header = ["Категория", "Название", "Прочитано", "Всего", "Статус", "Источник", "Найденный тайтл", "Глав в источнике", "Происхождение"];
  const lines = state.entries.map((entry) => {
    const match: MatchResult | undefined = state.matches[entry.id];
    return [
      entry.category, entry.title, entry.read, entry.total, match?.status || "not_started",
      match?.selected?.source || "", match?.selected?.title || "", match?.selected?.chapters.length || 0,
      entry.origins.map((origin) => `${origin.source}: ${origin.read}/${origin.total}`).join(" | "),
    ].map(csvCell).join(";");
  });
  return `\uFEFF${header.map(csvCell).join(";")}\r\n${lines.join("\r\n")}`;
}
