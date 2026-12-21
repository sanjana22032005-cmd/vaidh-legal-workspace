import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import { CaseStatusBadge, RestrictedBadge, RoleBadge } from "@/components/data/badges";
import { ErrorState, NotFoundScreen, PermissionNotice } from "@/components/feedback/states";
import { AppLink, useCurrentPath } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, hasCode, type CaseDetail, type CasePermission, type CaseRole, type WithEtag } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { pathFor, type CaseTab } from "@/lib/nav";
import { cn } from "@/lib/utils";

interface CaseContextValue {
  detail: CaseDetail;
  /** Send back as If-Match when changing the case (C4). */
  etag: string | null;
  refetch: () => void;
  /**
   * The server said the caller's role on this case changed while a screen was open
   * (`role.changed` on the draft's socket, or the role on a polled working copy).
   * Shows the new role at once and reads the case again (C3) for the new permissions,
   * without unmounting the screen: unsaved text in an open draft stays where it is.
   */
  roleChanged: (role: CaseRole) => void;
  /**
   * True from the moment a role change could not be confirmed by the server (C3 failed, or
   * did not answer in time) until it is. Meanwhile `my_permissions` holds nothing beyond
   * reading the case, so every action gated by `useCan` is withheld.
   */
  permissionsUnconfirmed: boolean;
}

/** Pauses between attempts to read the case again after a live role change. */
export const ROLE_REFRESH_RETRY_MS = [0, 1_000, 3_000, 8_000];
/** After those, the case is read again at this interval until the server answers. */
export const ROLE_REFRESH_SLOW_MS = 15_000;
/** A read still unanswered after this long counts as unconfirmed: permissions are withheld. */
export const ROLE_REFRESH_GRACE_MS = 2_000;
/**
 * What stays while permissions are unconfirmed: reading the case the member already has
 * open. Nothing is added and nothing is worked out from the role name; every other
 * permission returns only in the server's next answer.
 */
const KEPT_WHILE_UNCONFIRMED: readonly CasePermission[] = ["case.read"];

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

  // The case as read again after a live role change. It replaces the loaded copy without
  // the loading state, so the open screen is not unmounted. A full reload discards it.
  const [live, setLive] = useState<{
    base: WithEtag<CaseDetail>;
    value: WithEtag<CaseDetail>;
    unconfirmed: boolean;
  } | null>(null);
  const base = loaded.status === "success" ? loaded.data : null;
  const baseRef = useRef(base);
  baseRef.current = base;
  const current = base ? (live && live.base === base ? live.value : base) : null;
  const currentRef = useRef(current);
  currentRef.current = current;
  const permissionsUnconfirmed = Boolean(base && live && live.base === base && live.unconfirmed);
  const unconfirmedRef = useRef(permissionsUnconfirmed);
  unconfirmedRef.current = permissionsUnconfirmed;
  /** Counts role changes, so an older reply never overwrites a newer one. */
  const roleRun = useRef(0);
  useEffect(
    () => () => {
      roleRun.current += 1;
    },
    [caseId],
  );

  const roleChanged = useCallback(
    (role: CaseRole) => {
      const startBase = baseRef.current;
      const shown = currentRef.current;
      if (!startBase || !shown) return;
      const run = ++roleRun.current;
      const stillCurrent = () => roleRun.current === run && baseRef.current === startBase;
      // The role comes from the server's message. The permissions are never derived from
      // it: they are replaced by what C3 returns.
      if (shown.data.my_role !== role) {
        setLive({
          base: startBase,
          value: { ...shown, data: { ...shown.data, my_role: role } },
          unconfirmed: unconfirmedRef.current,
        });
      }
      // Fail closed: once the server's answer is late or missing, nothing beyond reading
      // is offered. The screen is not unmounted, so text typed in an open draft stays.
      const withhold = () => {
        const now = currentRef.current;
        if (!stillCurrent() || !now) return;
        unconfirmedRef.current = true;
        setLive({
          base: startBase,
          value: {
            ...now,
            data: {
              ...now.data,
              my_role: role,
              my_permissions: now.data.my_permissions.filter((p) => KEPT_WHILE_UNCONFIRMED.includes(p)),
            },
          },
          unconfirmed: true,
        });
      };
      const grace = setTimeout(withhold, ROLE_REFRESH_GRACE_MS);
      void (async () => {
        for (let attempt = 0; ; attempt += 1) {
          const pause = ROLE_REFRESH_RETRY_MS[attempt] ?? ROLE_REFRESH_SLOW_MS;
          if (pause > 0) await new Promise((resolve) => setTimeout(resolve, pause));
          if (!stillCurrent()) {
            clearTimeout(grace);
            return;
          }
          try {
            const value = await api.cases.get(caseId);
            clearTimeout(grace);
            if (stillCurrent()) {
              unconfirmedRef.current = false;
              setLive({ base: startBase, value, unconfirmed: false });
            }
            return;
          } catch (error) {
            clearTimeout(grace);
            withhold();
            // No longer a member, or signed out: the draft's own notice and the session
            // layer handle those, and the permissions stay withheld. Anything else is
            // tried again until the server answers.
            if (hasCode(error, "not_found") || hasCode(error, "unauthenticated")) return;
          }
        }
      })();
    },
    [caseId],
  );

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

  const { data: detail, etag } = current ?? loaded.data;
  const tabs = TABS.filter((t) => detail.my_permissions.includes(t.needs));

  return (
    <CaseContext.Provider value={{ detail, etag, refetch: loaded.refetch, roleChanged, permissionsUnconfirmed }}>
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
      {permissionsUnconfirmed ? (
        <div className="mx-auto w-full max-w-[88rem] px-4 pt-4 sm:px-6">
          <div
            role="alert"
            className="flex flex-col gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-2.5 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 gap-2.5">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p className="min-w-0 leading-relaxed">
                Your role on this case changed and your permissions could not be confirmed. Actions that need them are
                switched off until they are. Anything you have typed stays on this screen.
              </p>
            </div>
            <Button size="sm" variant="outline" className="shrink-0 self-start sm:self-auto" onClick={() => roleChanged(detail.my_role)}>
              Check again
            </Button>
          </div>
        </div>
      ) : null}
      {children}
    </CaseContext.Provider>
  );
}
