import { ArrowRight, Bell, Briefcase, Loader2, Plus, Search, Settings } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/feedback/states";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { SegmentedControl } from "@/components/data/SegmentedControl";
import { StatTile } from "@/components/data/StatTile";
import { StatusBadge } from "@/components/data/badges";
import { AppLink } from "@/components/nav/AppLink";
import { useNotifications } from "@/features/notifications/useNotifications";
import { formatDateTime } from "@/lib/format";
import type { Destination } from "@/lib/nav";
import { useMe, useSession } from "@/features/auth/session";
import { api, describeError, type ActivityEvent, type CaseStatus, type CaseSummary } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { CaseList } from "./CaseList";
import { filterCases } from "./search";
import { CreateCaseDialog } from "./CreateCaseDialog";

export type CaseStatusFilter = "all" | CaseStatus;

const PAGE_SIZE = 50;

const QUICK =
  "flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-sm font-medium transition-colors hover:bg-accent/50";

/**
 * Dashboard. Uses GET /cases (C1), GET /auth/me (A3), persistent notifications, and
 * GET /activity (authorized cross-case recent activity derived from append-only audit_log).
 */
function activityDestination(item: ActivityEvent): Destination {
  if (item.document_id && (item.action.startsWith("review.") || item.action.startsWith("merge.")) && item.entity_id) {
    return { to: "review", caseId: item.case_id, docId: item.document_id, reviewId: item.entity_id };
  }
  if (item.document_id) {
    return {
      to: "document",
      caseId: item.case_id,
      docId: item.document_id,
      ...(item.branch_id ? { branch: item.branch_id } : {}),
    };
  }
  if (item.action.startsWith("evidence.")) {
    return { to: "evidence", caseId: item.case_id };
  }
  if (item.action.startsWith("access.")) {
    return { to: "case", caseId: item.case_id, tab: "members" };
  }
  return { to: "case", caseId: item.case_id, tab: "workspace" };
}

export function CasesDashboard({
  status,
  onStatusChange,
}: {
  status: CaseStatusFilter;
  onStatusChange: (status: CaseStatusFilter) => void;
}) {
  const me = useMe();
  const { refresh } = useSession();
  // firm.partner comes from the firm role the server reported; the server still enforces it on C2.
  const canCreate = me.firm.firm_role === "partner";
  const [createOpen, setCreateOpen] = useState(false);
  const [query, setQuery] = useState("");
  const notifications = useNotifications();
  const activity = useAsync((signal) => api.activity.list({ limit: 6 }, { signal }), []);

  const firstPage = useAsync(
    (signal) =>
      api.cases.list(status === "all" ? { limit: PAGE_SIZE } : { status, limit: PAGE_SIZE }, {
        signal,
      }),
    [status],
  );

  // Further pages (cursor pagination, API contracts §1.1).
  const [more, setMore] = useState<CaseSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    setMore([]);
    setCursor(firstPage.data?.next_cursor ?? null);
  }, [firstPage.data]);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api.cases.list(
        status === "all" ? { limit: PAGE_SIZE, cursor } : { status, limit: PAGE_SIZE, cursor },
      );
      setMore((current) => [...current, ...page.items]);
      setCursor(page.next_cursor);
    } catch (error) {
      toast.error(describeError(error).message);
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, loadingMore, status]);

  const cases = firstPage.data ? [...firstPage.data.items, ...more] : [];
  const newCaseButton = canCreate ? (
    <Button onClick={() => setCreateOpen(true)}>
      <Plus aria-hidden /> New case
    </Button>
  ) : null;

  const term = query.trim();
  const shown = filterCases(cases, query);
  const memberships = me.case_memberships;
  const recentActivity = activity.data?.items ?? [];

  return (
    <div className="mx-auto w-full max-w-[88rem] px-4 py-6 sm:px-6 lg:py-8">
      <PageHeader
        eyebrow={me.firm.name}
        title="Cases"
        description="The cases you are a member of. Access to each one is granted by a partner on that case."
        actions={newCaseButton}
      />

      <section aria-label="Summary" className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Your cases" value={memberships.length} hint="Cases you are a member of" />
        <StatTile label="As partner" value={memberships.filter((m) => m.role === "partner").length} hint="You approve and manage access" />
        <StatTile label="As editor" value={memberships.filter((m) => m.role === "editor").length} hint="You draft and edit" />
        <StatTile label="As reviewer" value={memberships.filter((m) => m.role === "reviewer").length} hint="You read and comment" />
      </section>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative min-w-0 sm:w-80">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search by name, reference or client"
                aria-label="Search your cases"
                className="pl-9"
              />
            </div>
            <div className="flex items-center gap-3">
              {firstPage.status === "success" && cases.length > 0 ? (
                <p className="text-xs text-muted-foreground" aria-live="polite">
                  {term ? `${shown.length} of ${cases.length}` : cases.length} {cases.length === 1 ? "case" : "cases"}
                  {cursor ? " loaded" : ""}
                </p>
              ) : null}
              <SegmentedControl
                label="Filter cases by status"
                value={status}
                onChange={onStatusChange}
                options={[
                  { value: "all", label: "All" },
                  { value: "open", label: "Open" },
                  { value: "closed", label: "Closed" },
                ]}
              />
            </div>
          </div>

          <section aria-label="Cases" className="panel mt-3 overflow-hidden">
            {firstPage.status === "loading" ? <ListSkeleton rows={3} /> : null}

            {firstPage.status === "error" ? (
              <ErrorState error={firstPage.error} onRetry={firstPage.refetch} title="Your cases could not be loaded" />
            ) : null}

            {firstPage.status === "success" && cases.length === 0 ? (
              status === "all" ? (
                <EmptyState icon={<Briefcase className="size-5" aria-hidden />} title="No cases yet" action={newCaseButton}>
                  {canCreate
                    ? "Create a case to start adding documents and people."
                    : "You will see a case here once a partner adds you to it."}
                </EmptyState>
              ) : (
                <EmptyState
                  icon={<Briefcase className="size-5" aria-hidden />}
                  title={status === "open" ? "No open cases" : "No closed cases"}
                  action={
                    <Button variant="outline" onClick={() => onStatusChange("all")}>
                      Show all cases
                    </Button>
                  }
                />
              )
            ) : null}

            {firstPage.status === "success" && cases.length > 0 && shown.length === 0 ? (
              <EmptyState
                icon={<Search className="size-5" aria-hidden />}
                title="No case matches your search"
                action={
                  <Button variant="outline" onClick={() => setQuery("")}>
                    Clear search
                  </Button>
                }
              >
                {cursor ? "Only the cases loaded so far are searched. Show more cases to search the rest." : `Nothing matches “${query.trim()}”.`}
              </EmptyState>
            ) : null}

            {firstPage.status === "success" && shown.length > 0 ? <CaseList cases={shown} /> : null}
          </section>

          {cursor ? (
            <div className="mt-5 flex justify-center">
              <Button variant="outline" onClick={() => void loadMore()} disabled={loadingMore} aria-busy={loadingMore}>
                {loadingMore ? (
                  <>
                    <Loader2 className="animate-spin" aria-hidden /> Loading…
                  </>
                ) : (
                  "Show more cases"
                )}
              </Button>
            </div>
          ) : null}
        </div>

        <aside className="space-y-6">
          <section aria-labelledby="quick-actions">
            <h2 id="quick-actions" className="eyebrow">
              Quick actions
            </h2>
            <div className="panel mt-2 divide-y overflow-hidden">
              {canCreate ? (
                <button type="button" onClick={() => setCreateOpen(true)} className={QUICK}>
                  <Plus className="size-4 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">New case</span>
                </button>
              ) : null}
              <AppLink dest={{ to: "notifications", filter: "unread" }} className={QUICK}>
                <Bell className="size-4 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">Unread notifications</span>
                {notifications.unread > 0 ? <StatusBadge tone="warning">{notifications.unread}</StatusBadge> : null}
              </AppLink>
              <AppLink dest={{ to: "settings" }} className={QUICK}>
                <Settings className="size-4 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">Account settings</span>
              </AppLink>
            </div>
          </section>

          <section aria-labelledby="recent-activity">
            <div className="flex items-center justify-between gap-2">
              <h2 id="recent-activity" className="eyebrow">
                Recent activity
              </h2>
            </div>
            <div className="panel mt-2 overflow-hidden">
              {activity.status === "loading" ? (
                <div role="status" aria-label="Loading recent activity" className="space-y-3 px-4 py-4">
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="h-4 w-3/5" />
                  <Skeleton className="h-4 w-2/3" />
                </div>
              ) : activity.status === "error" ? (
                <div className="px-4 py-4 text-sm text-muted-foreground">
                  <p>Recent activity could not be loaded.</p>
                  <Button variant="outline" size="sm" className="mt-3" onClick={activity.refetch}>
                    Try again
                  </Button>
                </div>
              ) : recentActivity.length === 0 ? (
                <p className="px-4 py-4 text-sm leading-relaxed text-muted-foreground">
                  Nothing has happened on your cases yet.
                </p>
              ) : (
                <>
                  <ul className="divide-y">
                    {recentActivity.map((item) => (
                      <li key={item.id}>
                        <AppLink
                          dest={activityDestination(item)}
                          className="block px-4 py-3 transition-colors hover:bg-accent/50"
                        >
                          <span className="flex items-start gap-2">
                            <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-brass" />
                            <span className="min-w-0 text-sm leading-snug">
                              {item.actor.kind === "user" ? `${item.actor.user.display_name}: ` : ""}
                              {item.summary}
                            </span>
                          </span>
                          <span className="mt-1 block pl-3.5 text-xs text-muted-foreground">
                            {item.case_name} ·{" "}
                            <time dateTime={item.occurred_at}>{formatDateTime(item.occurred_at)}</time>
                          </span>
                        </AppLink>
                      </li>
                    ))}
                  </ul>
                  <AppLink
                    dest={{ to: "notifications" }}
                    className="flex items-center justify-between gap-2 border-t px-4 py-2.5 text-sm font-medium text-primary hover:bg-accent/50"
                  >
                    All notifications <ArrowRight className="size-4" aria-hidden />
                  </AppLink>
                </>
              )}
            </div>
          </section>
        </aside>
      </div>

      <CreateCaseDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(created) => {
          setCreateOpen(false);
          toast.success(`${created.name} was created`, {
            description: created.restricted
              ? "It is restricted, so AI assistance is off. You are its first partner."
              : "You are its first partner.",
          });
          firstPage.refetch();
          void refresh();
        }}
      />
    </div>
  );
}
