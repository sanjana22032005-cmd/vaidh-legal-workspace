import type { AppNotification, NotificationKind, NotificationTarget } from "@/lib/notifications";
import type { Destination } from "@/lib/nav";

export type NotificationFilter = "all" | "unread";

export const KIND_LABEL: Record<NotificationKind, string> = {
  review: "Review",
  approval: "Approval",
  merge: "Merge",
  comment: "Comment",
  evidence: "Evidence",
  access: "Access",
};

export function unreadCount(items: readonly AppNotification[]): number {
  return items.filter((item) => !item.read).length;
}

export function filterNotifications(items: readonly AppNotification[], filter: NotificationFilter): AppNotification[] {
  return filter === "unread" ? items.filter((item) => !item.read) : [...items];
}

export function withRead(items: readonly AppNotification[], id: string): AppNotification[] {
  return items.map((item) => (item.id === id ? { ...item, read: true } : item));
}

export function withAllRead(items: readonly AppNotification[]): AppNotification[] {
  return items.map((item) => (item.read ? item : { ...item, read: true }));
}

/** Where a notification leads, and what the link says. Null when there is nowhere to go. */
export function destinationFor(target: NotificationTarget | null): { dest: Destination; label: string } | null {
  if (!target) return null;
  switch (target.type) {
    case "case":
      return { dest: { to: "case", caseId: target.caseId, tab: "workspace" }, label: "Open case" };
    case "members":
      return { dest: { to: "case", caseId: target.caseId, tab: "members" }, label: "Open members" };
    case "document":
      return {
        dest: { to: "document", caseId: target.caseId, docId: target.documentId, ...(target.branchId ? { branch: target.branchId } : {}) },
        label: "Open draft",
      };
    case "review":
      return { dest: { to: "review", caseId: target.caseId, docId: target.documentId, reviewId: target.reviewId }, label: "Open review" };
    case "evidence":
      return { dest: { to: "evidence", caseId: target.caseId, ...(target.entryId ? { entry: target.entryId } : {}) }, label: "Open evidence" };
  }
}
