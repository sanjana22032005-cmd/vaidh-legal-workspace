/** Where a link can go. Kept free of any router so features stay framework-agnostic. */
export type CaseTab = "workspace" | "evidence" | "members" | "settings" | "audit";

/** Panels of the source file viewer. */
export type SourceView = "preview" | "text" | "changes";

export type Destination =
  | { to: "dashboard" }
  | { to: "login" }
  | { to: "case"; caseId: string; tab: CaseTab }
  | { to: "source"; caseId: string; fileId: string; view?: SourceView; block?: number }
  | { to: "document"; caseId: string; docId: string; branch?: string }
  | { to: "history"; caseId: string; docId: string; branch?: string; rev?: string; compare?: string };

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
  }
}
