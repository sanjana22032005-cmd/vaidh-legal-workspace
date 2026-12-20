/** Shared helpers for the mock's stored files. */
import type { SourceFile, Uuid } from "@/lib/api/types";
import { PDF } from "../fixtures";
import { userRef } from "./access";
import { buildDocx, buildPdf } from "./sample-files";
import { getState, type SourceRecord } from "./state";

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Generates bytes, size and hash for the seeded files, once. */
export function filesReady(): Promise<void> {
  const state = getState();
  state.filesReady ??= (async () => {
    for (const record of state.sources) {
      if (record.bytes) continue;
      if (record.media_type === PDF) {
        const { bytes, pages } = buildPdf(record.blocks);
        record.bytes = bytes;
        record.blocks = record.blocks.map((block, i) => ({ ...block, page: pages[i] ?? 1 }));
      } else {
        record.bytes = buildDocx(record.blocks);
      }
      record.size_bytes = record.bytes.length;
      record.sha256 = await sha256Hex(record.bytes);
    }
  })();
  return state.filesReady;
}

/** "Older version" is derived: a later row replaces this one. It is never stored. */
export function isLatest(record: SourceRecord): boolean {
  return !getState().sources.some((other) => other.replaces_file_id === record.id);
}

export function toSourceFile(record: SourceRecord): SourceFile {
  const latest = isLatest(record);
  return {
    id: record.id,
    case_id: record.case_id,
    source_group_id: record.source_group_id,
    source_key: record.source_key,
    revision_no: record.revision_no,
    replaces_file_id: record.replaces_file_id,
    is_latest: latest,
    label: latest ? null : "Older version",
    display_name: record.display_name,
    folder_path: record.folder_path,
    original_filename: record.original_filename,
    media_type: record.media_type,
    size_bytes: record.size_bytes,
    sha256: record.sha256,
    uploaded_by: userRef(record.uploaded_by),
    created_at: record.created_at,
  };
}

export function caseSources(caseId: Uuid): SourceRecord[] {
  return getState().sources.filter((s) => s.case_id === caseId);
}

export function inFolder(folderPath: string, prefix: string | undefined): boolean {
  if (!prefix) return true;
  return folderPath === prefix || folderPath.startsWith(`${prefix}/`);
}
