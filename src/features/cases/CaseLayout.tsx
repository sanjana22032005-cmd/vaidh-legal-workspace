import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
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
  const tabsRef = useRef<HTMLElement>(null);
  const ready = loaded.status === "success";

  // On a narrow screen the tabs scroll sideways: keep the current one in view.
  useEffect(() => {
    if (!ready) return;
    const current = tabsRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    const strip = tabsRef.current;
    if (!current || !strip) return;
    const left = current.offsetLeft - strip.offsetLeft;
    if (left < strip.scrollLeft || left + current.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = Math.max(0, left - 24);
    }
  }, [path, ready]);

  if (loaded.status === "loading") {
    return (
      <div role="status" aria-label="Loading case" className="border-b bg-paper px-4 pt-4 pb-4 sm:px-6">
        <div className="mx-auto max-w-[88rem] space-y-2.5">
          <Skeleton className="h-6 w-72 max-w-full" />
          <Skeleton className="h-4 w-64 max-w-full" />
          <Skeleton className="h-6 w-96 max-w-full" />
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
        <div className="mx-auto max-w-[88rem] px-4 pt-4 sm:px-6">
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <div className="min-w-0">
              <h1 className="truncate text-xl leading-tight font-semibold">{detail.name}</h1>
              <p className="mt-0.5 flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
                <span className="shrink-0 font-mono text-xs">{detail.external_ref}</span>
                <span aria-hidden className="text-border">|</span>
                <span className="truncate">{detail.client_name}</span>
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {detail.restricted ? <RestrictedBadge /> : null}
              <CaseStatusBadge status={detail.status} />
              <RoleBadge role={detail.my_role} label="Your role" />
            </div>
          </div>

          <nav
            ref={tabsRef}
            aria-label="Case sections"
            className="relative -mx-4 mt-3 -mb-px flex gap-0.5 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0"
          >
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
                    "rounded-t-sm border-b-2 px-3 py-2 text-sm whitespace-nowrap transition-colors",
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
