import type { SourcesApi } from "../contract";
import { http } from "../http";
import type {
  ReferenceCheckResponse,
  ReplaceSourceResponse,
  SourceBlocksResponse,
  SourceVersionsResponse,
  UploadSourceResponse,
} from "../types";

const base = (caseId: string) => `/cases/${encodeURIComponent(caseId)}`;
const file = (caseId: string, fileId: string) =>
  `${base(caseId)}/source-files/${encodeURIComponent(fileId)}`;

/** Parts `file` (binary) and `metadata` (JSON), as §4.5 specifies. */
function multipart(fileToSend: File, metadata: unknown): FormData {
  const form = new FormData();
  form.append("file", fileToSend, fileToSend.name);
  form.append("metadata", JSON.stringify(metadata));
  return form;
}

export const realSourcesApi: SourcesApi = {
  async upload(caseId, input, options) {
    const { data } = await http.post<UploadSourceResponse>(`${base(caseId)}/sources`, {
      form: multipart(input.file, input.metadata),
      ...options,
    });
    return data;
  },
  async replace(caseId, sourceGroupId, input, options) {
    const { data } = await http.post<ReplaceSourceResponse>(
      `${base(caseId)}/sources/${encodeURIComponent(sourceGroupId)}/revisions`,
      { form: multipart(input.file, input.metadata), ...options },
    );
    return data;
  },
  async versions(caseId, sourceGroupId, options) {
    const { data } = await http.get<SourceVersionsResponse>(
      `${base(caseId)}/sources/${encodeURIComponent(sourceGroupId)}`,
      { ...options },
    );
    return data;
  },
  async content(caseId, fileId, disposition, options) {
    const res = await http.getBinary(`${file(caseId, fileId)}/content`, {
      query: { disposition },
      ...options,
    });
    return {
      blob: res.blob,
      media_type: res.contentType,
      sha256: res.headers.get("X-Content-SHA256"),
    };
  },
  async blocks(caseId, fileId, query, options) {
    const { data } = await http.get<SourceBlocksResponse>(`${file(caseId, fileId)}/blocks`, {
      query: { page: query?.page, from_ordinal: query?.from_ordinal, limit: query?.limit },
      ...options,
    });
    return data;
  },
  async referenceCheck(caseId, fileId, againstFileId, options) {
    const { data } = await http.get<ReferenceCheckResponse>(
      `${file(caseId, fileId)}/reference-check`,
      { query: { against: againstFileId }, ...options },
    );
    return data;
  },
};
