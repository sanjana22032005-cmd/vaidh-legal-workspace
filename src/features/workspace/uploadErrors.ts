import { describeError, hasCode } from "@/lib/api";

/** Limits the server enforces (API contracts §4.5). Checked here first only to save a round trip. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const ACCEPTED_EXTENSIONS = [".pdf", ".docx"];

/** A problem with the chosen file that can be seen before sending it, or null. */
export function fileProblem(file: File): string | null {
  const name = file.name.toLowerCase();
  if (!ACCEPTED_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    return "Only PDF and DOCX files can be uploaded.";
  }
  if (file.size > MAX_UPLOAD_BYTES) return "This file is larger than the 20 MB limit.";
  if (file.size === 0) return "This file is empty.";
  return null;
}

/** Plain-language text for the upload errors of S1 and S2. */
export function uploadErrorText(error: unknown): string {
  if (hasCode(error, "payload_too_large")) return "This file is larger than the 20 MB limit.";
  if (hasCode(error, "unsupported_media_type")) {
    return "Only PDF and DOCX files can be uploaded, and the file's contents must match its type.";
  }
  if (hasCode(error, "corrupt_file"))
    return "The file appears to be damaged and could not be read.";
  if (hasCode(error, "unsafe_archive")) return "The file was rejected for safety reasons.";
  if (hasCode(error, "permission_denied")) {
    return `Your role on this case does not allow uploads${error.requiredPermission ? ` (missing ${error.requiredPermission})` : ""}.`;
  }
  return describeError(error).message;
}
