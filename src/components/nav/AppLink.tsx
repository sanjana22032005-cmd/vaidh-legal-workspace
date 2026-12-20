/**
 * The only file outside src/routes that imports the router. Features and layout
 * components link through <AppLink dest={…}>, so a move to another router means
 * rewriting this file and the route files, nothing else.
 */
import { Link, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { CaseTab, Destination } from "@/lib/nav";

const CASE_TAB_ROUTE = {
  workspace: "/cases/$caseId/workspace",
  evidence: "/cases/$caseId/evidence",
  members: "/cases/$caseId/members",
  settings: "/cases/$caseId/settings",
  audit: "/cases/$caseId/audit",
} as const satisfies Record<CaseTab, string>;

interface AppLinkProps {
  dest: Destination;
  className?: string;
  children: ReactNode;
  "aria-current"?: "page";
  "aria-label"?: string;
}

export function AppLink({ dest, children, ...rest }: AppLinkProps) {
  switch (dest.to) {
    case "dashboard":
      return (
        <Link to="/dashboard" {...rest}>
          {children}
        </Link>
      );
    case "login":
      return (
        <Link to="/login" {...rest}>
          {children}
        </Link>
      );
    case "case":
      return (
        <Link to={CASE_TAB_ROUTE[dest.tab]} params={{ caseId: dest.caseId }} {...rest}>
          {children}
        </Link>
      );
    case "source":
      return (
        <Link
          to="/cases/$caseId/sources/$fileId"
          params={{ caseId: dest.caseId, fileId: dest.fileId }}
          search={{
            ...(dest.view ? { view: dest.view } : {}),
            ...(dest.block !== undefined ? { block: dest.block } : {}),
          }}
          {...rest}
        >
          {children}
        </Link>
      );
    case "document":
      return (
        <Link
          to="/cases/$caseId/documents/$docId"
          params={{ caseId: dest.caseId, docId: dest.docId }}
          search={dest.branch ? { branch: dest.branch } : {}}
          {...rest}
        >
          {children}
        </Link>
      );
    case "history":
      return (
        <Link
          to="/cases/$caseId/documents/$docId/history"
          params={{ caseId: dest.caseId, docId: dest.docId }}
          search={{
            ...(dest.branch ? { branch: dest.branch } : {}),
            ...(dest.rev ? { rev: dest.rev } : {}),
            ...(dest.compare ? { compare: dest.compare } : {}),
          }}
          {...rest}
        >
          {children}
        </Link>
      );
  }
}

export function useCurrentPath(): string {
  return useRouterState({ select: (state) => state.location.pathname });
}
