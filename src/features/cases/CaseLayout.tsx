import { createContext, useContext, type ReactNode } from "react";
import { CaseStatusBadge, RestrictedBadge, RoleBadge } from "@/components/data/badges";
import { ErrorState, NotFoundScreen, PermissionNotice } from "@/components/feedback/states";
import { AppLink, useCurrentPath } from "@/components/nav/AppLink";
import { Skeleton } from "@/components/ui/skeleton";
import { api, hasCode, type CaseDetail, type CasePermission } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { pathFor, type CaseTab } from "@/lib/nav";
import { cn } from "@/lib/utils";

interface CaseContextValue {
  detail: CaseDetail;
  /** Send back as If-Match when changing the case (C4). */
  etag: string | null;
  refetch: () => void;
}

const CaseContext = createContext<CaseContextValue | null>(null);

export function useCase(): CaseContextValue {
  const value = useContext(CaseContext);
  if (!value) throw new Error("useCase must be used inside a case route");
  return value;
}

/** True when the server listed this permission for the caller. The UI never derives it from the role. */
export function useCan(permission: CasePermission): boolean {
  return useCase().detail.my_permissions.includes(permission);
}

/** Shows its children only to members holding the permission; others see which one is missing. */
export function RequirePermission({
  permission,
  children,
}: {
  permission: CasePermission;
  children: ReactNode;
}) {
  return useCan(permission) ? <>{children}</> : <PermissionNotice permission={permission} />;
}

const TABS: { tab: CaseTab; label: string; needs: CasePermission }[] = [
  { tab: "workspace", label: "Workspace", needs: "case.read" },
  { tab: "evidence", label: "Evidence", needs: "case.read" },
  { tab: "reviews", label: "Reviews", needs: "case.read" },
  { tab: "merges", label: "Merge history", needs: "case.read" },
  { tab: "members", label: "Members", needs: "case.read" },
  { tab: "assistant", label: "AI assistant", needs: "ai.use" },
  { tab: "settings", label: "Settings", needs: "members.manage" },
  { tab: "audit", label: "Audit", needs: "audit.read" },
];

/**
 * Frame for every screen inside a case: loads the case with the caller's role and
 * permissions (C3), then shows the header and tabs. A 404 here means missing, another
 * firm's, or not a member; the three are deliberately indistinguishable.
 */
export function CaseLayout({ caseId, children }: { caseId: string; children: ReactNode }) {
  const loaded = useAsync((signal) => api.cases.get(caseId, { signal }), [caseId]);
  const path = useCurrentPath();

  if (loaded.status === "loading") {
    return (
      <div role="status" aria-label="Loading case" className="border-b bg-paper px-6 pt-8 pb-5">
        <div className="mx-auto max-w-6xl space-y-3">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-9 w-80 max-w-full" />
          <Skeleton className="h-4 w-64 max-w-full" />
        </div>
      </div>
    );
  }

  if (loaded.status === "error") {
    if (hasCode(loaded.error, "not_found")) return <NotFoundScreen className="pt-24" />;
    return <ErrorState error={loaded.error} onRetry={loaded.refetch} className="pt-24" />;
  }

  const { data: detail, etag } = loaded.data;
  const tabs = TABS.filter((t) => detail.my_permissions.includes(t.needs));

  return (
    <CaseContext.Provider value={{ detail, etag, refetch: loaded.refetch }}>
      <div className="border-b bg-paper">
        <div className="mx-auto max-w-6xl px-6 pt-8">
          <p className="font-mono text-xs text-muted-foreground">{detail.external_ref}</p>
          <div className="mt-1.5 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div className="min-w-0">
              <h1 className="truncate text-3xl font-semibold">{detail.name}</h1>
              <p className="mt-1 truncate text-sm text-muted-foreground">{detail.client_name}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2 md:pt-1.5">
              {detail.restricted ? <RestrictedBadge /> : null}
              <CaseStatusBadge status={detail.status} />
              <RoleBadge role={detail.my_role} />
            </div>
          </div>

          <nav aria-label="Case sections" className="mt-6 -mb-px flex gap-1 overflow-x-auto">
            {tabs.map(({ tab, label }) => {
              const dest = { to: "case", caseId: detail.id, tab } as const;
              // Source files and drafts are opened from the workspace, so they sit under its tab;
              // a review of a draft sits under Reviews.
              const inReview = /\/documents\/[^/]+\/reviews(\/|$)/.test(path);
              const active =
                path === pathFor(dest) ||
                (tab === "reviews" && inReview) ||
                (tab === "workspace" &&
                  !inReview &&
                  (path.startsWith(`/cases/${detail.id}/sources/`) ||
                    path.startsWith(`/cases/${detail.id}/documents/`)));
              return (
                <AppLink
                  key={tab}
                  dest={dest}
                  {...(active ? { "aria-current": "page" as const } : {})}
                  className={cn(
                    "border-b-2 px-3 py-2.5 text-sm whitespace-nowrap transition-colors",
                    active
                      ? "border-primary font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
                  )}
                >
                  {label}
                </AppLink>
              );
            })}
          </nav>
        </div>
      </div>
      {children}
    </CaseContext.Provider>
  );
}
