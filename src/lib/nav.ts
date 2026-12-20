/** Where a link can go. Kept free of any router so features stay framework-agnostic. */
export type CaseTab = "workspace" | "evidence" | "members" | "settings" | "audit";

export type Destination =
  { to: "dashboard" } | { to: "login" } | { to: "case"; caseId: string; tab: CaseTab };

/** URL path of a destination, for comparing against the current location. */
export function pathFor(dest: Destination): string {
  switch (dest.to) {
    case "dashboard":
      return "/dashboard";
    case "login":
      return "/login";
    case "case":
      return `/cases/${dest.caseId}/${dest.tab}`;
  }
}
