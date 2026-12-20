import { ApiError, api, type SourceVersionsResponse } from "@/lib/api";

/**
 * Finds the versions of the file a link points at. Links, search hits and evidence
 * sources carry only a file ID, and the contracts have no endpoint that returns one
 * file by ID, so the group is found through the workspace (W1) and, for an older
 * version, through the version lists (S3) of the files that have more than one.
 */
export async function resolveSource(
  caseId: string,
  fileId: string,
  signal: AbortSignal,
): Promise<SourceVersionsResponse> {
  const workspace = await api.workspace.get(caseId, {}, { signal });
  const current = workspace.sources.find((source) => source.id === fileId);
  if (current) return api.sources.versions(caseId, current.source_group_id, { signal });
  for (const source of workspace.sources.filter((s) => s.revision_count > 1)) {
    const group = await api.sources.versions(caseId, source.source_group_id, { signal });
    if (group.versions.some((version) => version.id === fileId)) return group;
  }
  throw new ApiError({ status: 404, code: "not_found" });
}
