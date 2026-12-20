import type { SourcesApi } from "@/lib/api/contract";
import type { ReferenceMapping, Uuid } from "@/lib/api/types";
import { uuid } from "@/lib/ids";
import { evidenceLocators, PDF, type MockBlock } from "../fixtures";
import { idempotent, isUuid, notFound, requireCase } from "./access";
import { caseSources, filesReady, isLatest, sha256Hex, toSourceFile } from "./files";
import { parseUpload } from "./parse";
import { delay, fail, getState, requireCsrf, type SourceRecord } from "./state";

/** Resolved through the case: a file in another case is the same 404 as a missing one. */
function fileInCase(caseId: Uuid, fileId: Uuid): SourceRecord {
  const record = isUuid(fileId) ? caseSources(caseId).find((s) => s.id === fileId) : undefined;
  if (!record) notFound();
  return record;
}

async function parsed(file: File) {
  const result = await parseUpload(file);
  if (!result.ok) {
    const message =
      result.code === "payload_too_large"
        ? "File exceeds 20 MiB."
        : result.code === "unsupported_media_type"
          ? "Only DOCX and PDF are accepted."
          : "The file could not be read.";
    fail(result.status, result.code, message);
  }
  return result;
}

async function store(
  file: File,
  fields: Omit<
    SourceRecord,
    "size_bytes" | "sha256" | "bytes" | "blocks" | "media_type" | "created_at" | "original_filename"
  >,
  parse: { media_type: string; blocks: MockBlock[] },
): Promise<SourceRecord> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const record: SourceRecord = {
    ...fields,
    original_filename: file.name,
    media_type: parse.media_type,
    created_at: new Date().toISOString(),
    blocks: parse.blocks,
    bytes,
    size_bytes: bytes.length,
    sha256: await sha256Hex(bytes),
  };
  getState().sources.push(record);
  return record;
}

/** Text with clause numbers stripped, so a clause that only moved still compares equal. */
function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/^\s*\d+(\.\d+)*\.?\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function similarity(a: string, b: string): number {
  const left = a.split(" ");
  const right = new Set(b.split(" "));
  const shared = left.filter((word) => right.has(word)).length;
  return left.length + right.size === 0 ? 0 : (2 * shared) / (left.length + right.size);
}

export const mockSourcesApi: SourcesApi = {
  async upload(caseId, input, options) {
    await delay(options.signal);
    const { user } = requireCase(caseId, "case.upload");
    requireCsrf();
    const fingerprint = JSON.stringify([caseId, input.metadata, input.file.name, input.file.size]);
    return idempotent(user.id, options.idempotencyKey, fingerprint, async () => {
      const display_name = input.metadata.display_name.trim();
      const folder_path = input.metadata.folder_path.trim();
      const source_key = input.metadata.source_key?.trim() || null;
      if (!display_name || folder_path.startsWith("/") || folder_path.split("/").includes("..")) {
        fail(422, "validation_error", "display_name or folder_path is not valid.");
      }
      const parse = await parsed(input.file);
      await filesReady();
      const clash = caseSources(caseId).some(
        (s) =>
          s.revision_no === 1 &&
          ((s.folder_path === folder_path &&
            s.display_name.toLowerCase() === display_name.toLowerCase()) ||
            (source_key !== null && s.source_key === source_key)),
      );
      if (clash)
        fail(409, "name_conflict", "That name or source key is already used in this case.");
      const id = uuid();
      const record = await store(
        input.file,
        {
          id,
          case_id: caseId,
          source_group_id: id,
          source_key,
          revision_no: 1,
          replaces_file_id: null,
          display_name,
          folder_path,
          uploaded_by: user.id,
        },
        parse,
      );
      return {
        source_file: toSourceFile(record),
        parse: { blocks: parse.blocks.length, pages: parse.pages },
      };
    });
  },

  async replace(caseId, sourceGroupId, input, options) {
    await delay(options.signal);
    const { user } = requireCase(caseId, "case.upload");
    requireCsrf();
    const fingerprint = JSON.stringify([
      caseId,
      sourceGroupId,
      input.metadata,
      input.file.name,
      input.file.size,
    ]);
    return idempotent(user.id, options.idempotencyKey, fingerprint, async () => {
      await filesReady();
      const group = caseSources(caseId).filter((s) => s.source_group_id === sourceGroupId);
      const previous = group.find((s) => s.id === input.metadata.replaces_file_id);
      if (group.length === 0 || !previous) notFound();
      const latest = group.find(isLatest);
      if (latest && latest.id !== previous.id) {
        fail(409, "stale_replace_target", "A newer version already exists.", {
          latest_file_id: latest.id,
        });
      }
      const parse = await parsed(input.file);
      const record = await store(
        input.file,
        {
          id: uuid(),
          case_id: caseId,
          source_group_id: sourceGroupId,
          source_key: previous.source_key,
          revision_no: previous.revision_no + 1,
          replaces_file_id: previous.id,
          display_name: previous.display_name,
          folder_path: previous.folder_path,
          uploaded_by: user.id,
        },
        parse,
      );
      return {
        source_file: toSourceFile(record),
        previous: toSourceFile(previous),
        reference_check_href: `/cases/${caseId}/source-files/${record.id}/reference-check?against=${previous.id}`,
      };
    });
  },

  async versions(caseId, sourceGroupId, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    await filesReady();
    const group = caseSources(caseId).filter((s) => s.source_group_id === sourceGroupId);
    if (group.length === 0) notFound();
    return {
      source_group_id: sourceGroupId,
      versions: group.sort((a, b) => b.revision_no - a.revision_no).map(toSourceFile),
    };
  },

  async content(caseId, fileId, disposition, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    await filesReady();
    const record = fileInCase(caseId, fileId);
    if (disposition === "inline" && record.media_type !== PDF) {
      fail(400, "bad_request", "inline is only available for PDF.");
    }
    if (!record.bytes) fail(410, "source_unavailable", "Source unavailable.");
    return {
      blob: new Blob([record.bytes as BlobPart], { type: record.media_type }),
      media_type: record.media_type,
      sha256: record.sha256,
    };
  },

  async blocks(caseId, fileId, query, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    await filesReady();
    const record = fileInCase(caseId, fileId);
    const limit = Math.min(Math.max(query?.limit ?? 50, 1), 200);
    const items = record.blocks
      .filter(
        (b) =>
          (query?.page === undefined || b.page === query.page) &&
          (query?.from_ordinal === undefined || b.ordinal >= query.from_ordinal),
      )
      .slice(0, limit)
      .map((b) => ({
        ordinal: b.ordinal,
        page: b.page,
        heading_path: b.heading_path,
        text: b.text,
      }));
    return { items };
  },

  async referenceCheck(caseId, fileId, againstFileId, options) {
    await delay(options?.signal);
    requireCase(caseId, "case.read");
    await filesReady();
    const to = fileInCase(caseId, fileId);
    const from = fileInCase(caseId, againstFileId);
    if (from.source_group_id !== to.source_group_id) {
      fail(422, "validation_error", "against must be a version of the same file.");
    }
    const candidates = to.blocks.filter((b) => !b.heading);
    const used = new Set<number>();
    const mappings: ReferenceMapping[] = [];
    for (const block of from.blocks.filter((b) => !b.heading)) {
      const text = normalise(block.text);
      const free = candidates.filter((c) => !used.has(c.ordinal));
      const exact = free.find((c) => normalise(c.text) === text);
      let target = exact;
      let score = 1;
      if (!target) {
        score = 0;
        for (const candidate of free) {
          const s = similarity(text, normalise(candidate.text));
          if (s > score) {
            score = s;
            target = candidate;
          }
        }
        if (!target || score < 0.6) continue;
      }
      used.add(target.ordinal);
      mappings.push({
        from_ordinal: block.ordinal,
        from_heading: block.heading_path,
        to_ordinal: target.ordinal,
        to_heading: target.heading_path,
        match: exact ? "exact" : "similar",
        similarity: Math.round(score * 100) / 100,
        verdict: exact ? "valid" : "needs_review",
      });
    }
    const toReview = new Set(
      mappings.filter((m) => m.verdict === "needs_review").map((m) => m.from_ordinal),
    );
    return {
      from_file: toSourceFile(from),
      to_file: toSourceFile(to),
      mappings,
      unmatched_new: candidates
        .filter((c) => !used.has(c.ordinal))
        .map((c) => ({ ordinal: c.ordinal, heading: c.heading_path })),
      impact: {
        entries_to_review: evidenceLocators
          .filter((e) => e.source_file_id === from.id && toReview.has(e.block_ordinal))
          .map((e) => e.id),
      },
    };
  },
};
