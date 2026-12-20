/** Where a link can go. Kept free of any router so features stay framework-agnostic. */
export type CaseTab = "workspace" | "evidence" | "reviews" | "merges" | "members" | "assistant" | "settings" | "audit";

export const CASE_TAB_LABEL: Record<CaseTab, string> = {
  workspace: "Workspace",
  evidence: "Evidence",
  reviews: "Reviews",
  merges: "Merge history",
  members: "Members",
  assistant: "AI assistant",
  settings: "Settings",
  audit: "Audit",
};

/** Panels of one review. */
export type ReviewTab = "changes" | "merge" | "activity";

/** Panels of the source file viewer. */
export type SourceView = "preview" | "text" | "changes";

export type Destination =
  | { to: "dashboard" }
  | { to: "login" }
  | { to: "notifications"; filter?: "unread" }
  | { to: "settings" }
  | { to: "case"; caseId: string; tab: CaseTab }
  | { to: "source"; caseId: string; fileId: string; view?: SourceView; block?: number }
  | { to: "document"; caseId: string; docId: string; branch?: string }
  | { to: "history"; caseId: string; docId: string; branch?: string; rev?: string; compare?: string }
  | { to: "evidence"; caseId: string; entry?: string }
  | { to: "reviews"; caseId: string; doc?: string }
  | { to: "review"; caseId: string; docId: string; reviewId: string; tab?: ReviewTab };

/** URL path of a destination, for comparing against the current location. */
export function pathFor(dest: Destination): string {
  switch (dest.to) {
    case "dashboard":
      return "/dashboard";
    case "login":
      return "/login";
    case "notifications":
      return "/notifications";
    case "settings":
      return "/settings";
    case "case":
      return `/cases/${dest.caseId}/${dest.tab}`;
    case "source":
      return `/cases/${dest.caseId}/sources/${dest.fileId}`;
    case "document":
      return `/cases/${dest.caseId}/documents/${dest.docId}`;
    case "history":
      return `/cases/${dest.caseId}/documents/${dest.docId}/history`;
    case "evidence":
      return `/cases/${dest.caseId}/evidence`;
    case "reviews":
      return `/cases/${dest.caseId}/reviews`;
    case "review":
      return `/cases/${dest.caseId}/documents/${dest.docId}/reviews/${dest.reviewId}`;
  }
}

export interface Crumb {
  label: string;
  /** Absent for the page the reader is on. */
  dest?: Destination;
}

const isCaseTab = (value: string): value is CaseTab => Object.prototype.hasOwnProperty.call(CASE_TAB_LABEL, value);

/**
 * The trail shown above every signed-in page: firm level (Cases, Notifications, Settings),
 * then the case, then the section. Case names come from the reader's own memberships, so a
 * case they cannot see is never named.
 */
export function breadcrumbsFor(path: string, cases: readonly { case_id: string; case_name: string }[]): Crumb[] {
  const parts = path.split("/").filter(Boolean);
  if (parts[0] === "notifications") return [{ label: "Notifications" }];
  if (parts[0] === "settings") return [{ label: "Settings" }];
  if (parts[0] !== "cases" || !parts[1]) return [{ label: "Cases" }];

  const caseId = parts[1];
  const known = cases.find((item) => item.case_id === caseId);
  const trail: Crumb[] = [{ label: "Cases", dest: { to: "dashboard" } }];
  // Not a member (or the case does not exist): the page says "Not found", and so does the trail.
  if (!known) return [...trail, { label: "Not found" }];
  trail.push({ label: known.case_name, dest: { to: "case", caseId, tab: "workspace" } });

  const section = parts[2] ?? "workspace";
  if (section === "sources") {
    trail.push({ label: CASE_TAB_LABEL.workspace, dest: { to: "case", caseId, tab: "workspace" } }, { label: "Source file" });
  } else if (section === "documents" && parts[3]) {
    const docId = parts[3];
    if (parts[4] === "reviews") {
      trail.push({ label: CASE_TAB_LABEL.reviews, dest: { to: "case", caseId, tab: "reviews" } }, { label: "Review" });
    } else {
      trail.push({ label: CASE_TAB_LABEL.workspace, dest: { to: "case", caseId, tab: "workspace" } });
      if (parts[4] === "history") trail.push({ label: "Draft", dest: { to: "document", caseId, docId } }, { label: "Version history" });
      else trail.push({ label: "Draft" });
    }
  } else {
    trail.push({ label: isCaseTab(section) ? CASE_TAB_LABEL[section] : "Not found" });
  }
  return trail;
}
