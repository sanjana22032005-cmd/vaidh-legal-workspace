/** Where a link can go. Kept free of any router so features stay framework-agnostic. */
export type CaseTab = "workspace" | "evidence" | "reviews" | "merges" | "members" | "settings" | "audit";

/** Panels of one review. */
export type ReviewTab = "changes" | "merge" | "activity";

/** Panels of the source file viewer. */
export type SourceView = "preview" | "text" | "changes";

export type Destination =
  | { to: "dashboard" }
  | { to: "login" }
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
