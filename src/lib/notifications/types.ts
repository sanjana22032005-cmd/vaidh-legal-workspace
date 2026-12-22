/**
 * Notifications are not part of the API contracts: there is no endpoint to list them, mark
 * them read or deliver them. This is the shape the screens work with until one exists.
 * Nothing here is sent to or read from a server.
 */
import type { IsoTimestamp, Uuid } from "@/lib/api/types";

export type NotificationKind = "review" | "approval" | "merge" | "comment" | "evidence" | "access";

/** Where a notification leads. Null when there is nowhere to go. */
export type NotificationTarget =
  | { type: "case"; caseId: Uuid }
  | { type: "members"; caseId: Uuid }
  | { type: "document"; caseId: Uuid; documentId: Uuid; branchId?: Uuid }
  | { type: "review"; caseId: Uuid; documentId: Uuid; reviewId: Uuid }
  | { type: "evidence"; caseId: Uuid; entryId?: Uuid };

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  /** Shown as context: the case the notification belongs to. */
  case_name: string | null;
  created_at: IsoTimestamp;
  read: boolean;
  target: NotificationTarget | null;
}

export interface NotificationsSource {
  /** False when there is nothing to read notifications from. */
  readonly available: boolean;
  /** True only for in-memory sample fixtures; false for the persistent backend. */
  readonly isSample?: boolean;
  list(userId: Uuid): Promise<AppNotification[]>;
  markRead(userId: Uuid, id: string): Promise<void>;
  markUnread?(userId: Uuid, id: string): Promise<void>;
  markAllRead(userId: Uuid): Promise<void>;
  remove?(userId: Uuid, id: string): Promise<void>;
}

/** Categories shown under notification preferences. Preview only: nothing stores them. */
export const NOTIFICATION_KINDS: readonly { kind: NotificationKind; label: string; hint: string }[] = [
  { kind: "review", label: "Review requests", hint: "A review is opened, submitted or sent back." },
  { kind: "approval", label: "Approvals", hint: "A partner approves, or an approval stops applying." },
  { kind: "merge", label: "Merges", hint: "Approved changes are merged into a draft." },
  { kind: "comment", label: "Comments", hint: "Someone comments on or replies in a draft you work on." },
  { kind: "evidence", label: "Evidence", hint: "A value is corrected or approved." },
  { kind: "access", label: "Access", hint: "You are added to a case, or an invitation is accepted." },
];
