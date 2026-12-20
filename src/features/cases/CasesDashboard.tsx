import { Briefcase, Loader2, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/feedback/states";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useMe, useSession } from "@/features/auth/session";
import { api, describeError, type CaseStatus, type CaseSummary } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { CaseList } from "./CaseList";
import { CreateCaseDialog } from "./CreateCaseDialog";

export type CaseStatusFilter = "all" | CaseStatus;

const PAGE_SIZE = 50;

/**
 * Dashboard. Uses only GET /cases (C1) and what GET /auth/me (A3) already returned;
 * there is no firm-wide summary or activity endpoint, so none is shown.
 */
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

  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-10 lg:py-14">
      <PageHeader
        eyebrow={me.firm.name}
        title="Cases"
        description="The cases you are a member of. Access to each one is granted by a partner on that case."
        actions={newCaseButton}
      />

      <div className="mt-8 flex items-center justify-between gap-4">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={status}
          onValueChange={(value) => {
            if (value === "all" || value === "open" || value === "closed") onStatusChange(value);
          }}
          aria-label="Filter cases by status"
        >
          <ToggleGroupItem value="all" className="px-3.5">
            All
          </ToggleGroupItem>
          <ToggleGroupItem value="open" className="px-3.5">
            Open
          </ToggleGroupItem>
          <ToggleGroupItem value="closed" className="px-3.5">
            Closed
          </ToggleGroupItem>
        </ToggleGroup>
        {firstPage.status === "success" && cases.length > 0 ? (
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {cases.length} {cases.length === 1 ? "case" : "cases"}
            {cursor ? " shown" : ""}
          </p>
        ) : null}
      </div>

      <section
        aria-label="Cases"
        className="mt-4 overflow-hidden rounded-lg border bg-card shadow-sheet"
      >
        {firstPage.status === "loading" ? <ListSkeleton rows={3} /> : null}

        {firstPage.status === "error" ? (
          <ErrorState
            error={firstPage.error}
            onRetry={firstPage.refetch}
            title="Your cases could not be loaded"
          />
        ) : null}

        {firstPage.status === "success" && cases.length === 0 ? (
          status === "all" ? (
            <EmptyState
              icon={<Briefcase className="size-5" aria-hidden />}
              title="No cases yet"
              action={newCaseButton}
            >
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

        {firstPage.status === "success" && cases.length > 0 ? <CaseList cases={cases} /> : null}
      </section>

      {cursor ? (
        <div className="mt-6 flex justify-center">
          <Button variant="outline" onClick={() => void loadMore()} disabled={loadingMore}>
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
