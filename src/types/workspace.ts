import type { BuildReport, LibraryEntry, MatchResult } from "@contracts/nimbus";
import type { AiFixes } from "@/core/ai-fix";

export type Step = "sources" | "review" | "questions" | "build" | "result";
export type Theme = "dark" | "light" | "system";
export type Language = "ru" | "en";

export type WorkspaceState = {
  version: 1;
  entries: LibraryEntry[];
  matches: Record<string, MatchResult>;
  categoryNames: Record<string, string>;
  categoryOrder: string[];
  selectedCategories: string[];
  /** AI title suggestions awaiting user confirmation, keyed by entry id. */
  aiFixes: AiFixes;
  mode: "new" | "append";
};

export type CompletedBuild = {
  blob: Blob;
  buffer?: ArrayBuffer;
  report: BuildReport;
  filename: string;
  format: "tmb" | "tachibk";
};

export const emptyWorkspace: WorkspaceState = {
  version: 1,
  entries: [],
  matches: {},
  categoryNames: {},
  categoryOrder: [],
  selectedCategories: [],
  aiFixes: {},
  mode: "new",
};
