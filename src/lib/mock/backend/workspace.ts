import type { WorkspaceApi } from "@/lib/api/contract";
import type { SearchHit } from "@/lib/api/types";
import { requireCase, userRef } from "./access";
import { caseSources, filesReady, inFolder, isLatest, toSourceFile } from "./files";
import { delay, fail, getState } from "./state";

const SNIPPET_RADIUS = 70;

/** A plain-text snippet around the first match, with [start, end) offsets of every match in it. */
function snippet(
  text: string,
  needle: string,
): { snippet: string; highlights: [number, number][] } {
  const lower = text.toLowerCase();
  const first = lower.indexOf(needle);
  const from = Math.max(0, first - SNIPPET_RADIUS);
  const to = Math.min(text.length, first + needle.length + SNIPPET_RADIUS);
  const prefix = from > 0 ? "…" : "";
  const body = text.slice(from, to);
  const out = `${prefix}${body}${to < text.length ? "…" : ""}`;
  const highlights: [number, number][] = [];
  const bodyLower = body.toLowerCase();
  for (
    let at = bodyLower.indexOf(needle);
    at >= 0;
    at = bodyLower.indexOf(needle, at + needle.length)
  ) {
    highlights.push([prefix.length + at, prefix.length + at + needle.length]);
  }
  return { snippet: out, highlights };
}

export const mockWorkspaceApi: WorkspaceApi = {
  async get(caseId, query, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    await filesReady();
    const all = caseSources(caseId);
    const sources = all
      .filter((record) => isLatest(record) && inFolder(record.folder_path, query?.folder_path))
      .sort((a, b) => a.display_name.localeCompare(b.display_name))
      .map((record) => ({
        ...toSourceFile(record),
        revision_count: all.filter((s) => s.source_group_id === record.source_group_id).length,
      }));
    const documents = getState()
      .documents.filter((d) => d.case_id === caseId && inFolder(d.folder_path, query?.folder_path))
      .map((d) => ({
        id: d.id,
        case_id: d.case_id,
        folder_path: d.folder_path,
        title: d.title,
        origin_source_file_id: d.origin_source_file_id,
        created_by: userRef(d.created_by),
        created_at: d.created_at,
      }));
    return { sources, documents };
  },

  async search(caseId, query, options) {
    await delay(options?.signal);
    // The case filter and membership check run before anything is searched.
    requireCase(caseId, "case.read");
    const needle = query.q.trim().toLowerCase();
    if (needle.length < 2) fail(422, "validation_error", "q must be at least 2 characters.");
    await filesReady();
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const scope = query.scope ?? "all";
    const items: SearchHit[] = [];
    // Draft text arrives with the editor stage; until then the mock searches source files only.
    if (scope !== "documents") {
      for (const record of caseSources(caseId)) {
        const file = toSourceFile(record);
        for (const block of record.blocks) {
          if (!block.text.toLowerCase().includes(needle)) continue;
          items.push({
            kind: "source",
            source_file_id: record.id,
            title: record.display_name,
            block_ordinal: block.ordinal,
            page: block.page,
            ...snippet(block.text, needle),
            label: file.label,
          });
        }
      }
    }
    // Current versions before older ones.
    items.sort((a, b) => Number(a.label !== null) - Number(b.label !== null));
    return { items: items.slice(0, limit), next_cursor: null };
  },
};
