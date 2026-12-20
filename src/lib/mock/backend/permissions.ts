/** Role → permission codes, from API contracts §2. The server decides these; the UI only reads them. */
import type { CasePermission, CaseRole } from "@/lib/api/types";

export const ROLE_PERMISSIONS: Record<CaseRole, readonly CasePermission[]> = {
  partner: [
    "case.read",
    "case.upload",
    "doc.edit",
    "doc.comment",
    "review.request",
    "review.request_changes",
    "review.approve",
    "evidence.correct",
    "evidence.approve",
    "ai.use",
    "members.manage",
    "audit.read",
  ],
  editor: [
    "case.read",
    "case.upload",
    "doc.edit",
    "doc.comment",
    "review.request",
    "review.request_changes",
    "evidence.correct",
    "ai.use",
  ],
  reviewer: ["case.read", "doc.comment", "review.request_changes"],
};
