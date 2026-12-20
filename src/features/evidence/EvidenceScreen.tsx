import { ChevronLeft, ChevronRight, FileSearch, ListChecks, PencilLine } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState, ListSkeleton, NotFoundScreen } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCan, useCase } from "@/features/cases/CaseLayout";
import { api, hasCode, type EvidenceEntry } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { cn } from "@/lib/utils";
import { EvidenceApprovalDialog, EvidenceRevocationDialog } from "./EvidenceApprovalDialogs";
import { EvidenceCorrectionDialog } from "./EvidenceCorrectionDialog";
import { EvidenceDetailPanel } from "./EvidenceDetailPanel";
import { EvidenceFilters } from "./EvidenceFilters";
import { EvidenceTable } from "./EvidenceTable";
import { ExtractionDialog } from "./ExtractionDialog";
import {
  FIELD_STATUS_LABEL,
  buildRows,
  evidenceStats,
  fieldLabel,
  filterRows,
  type EvidenceFilters as Filters,
  type EvidenceRow,
  type EvidenceStatusFilter,
} from "./model";

const PAGE_SIZE = 10;

/** What the evidence page shows: its filters, the page of the table and the open entry. */
export interface EvidenceView extends Filters {
  page?: number;
  entry?: string;
}

function Stat({
  label,
  value,
  hint,
  active,
  onClick,
}: {
  label: string;
  value: number;
  hint: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-lg border bg-paper p-4 text-left shadow-sheet transition-colors hover:border-primary/40",
        active && "border-primary/60 bg-accent/40",
      )}
    >
      <span className="block text-xs text-muted-foreground">{label}</span>
      <span className="mt-1 block font-serif text-3xl font-semibold tabular-nums">{value}</span>
      <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>
    </button>
  );
}

/**
 * Evidence for one case: the E1 table with its filters, extraction (E2), corrections (E3)
 * and partner approval (E4, E5). What a user may do is read from the permissions the server
 * sent for this case; the server still decides on every call.
 */
export function EvidenceScreen({ view, onViewChange }: { view: EvidenceView; onViewChange: (next: EvidenceView) => void }) {
  const { detail } = useCase();
  const caseId = detail.id;
  const canCorrect = useCan("evidence.correct");
  const canApprove = useCan("evidence.approve");

  const loaded = useAsync(
    async (signal) => {
      const [table, workspace] = await Promise.all([api.evidence.table(caseId, { signal }), api.workspace.get(caseId, {}, { signal })]);
      return { table, sources: workspace.sources };
    },
    [caseId],
  );

  // After a change the table is read again; the last result stays on screen meanwhile, so an
  // open dialog or panel is not torn down.
  const last = useRef<{ caseId: string; data: NonNullable<typeof loaded.data> } | null>(null);
  if (loaded.status === "success") last.current = { caseId, data: loaded.data };
  const data = loaded.data ?? (last.current?.caseId === caseId ? last.current.data : undefined);

  const [extracting, setExtracting] = useState(false);
  const [correcting, setCorrecting] = useState<{ row: EvidenceRow | null } | null>(null);
  const [approving, setApproving] = useState<EvidenceRow | null>(null);
  const [revoking, setRevoking] = useState<EvidenceRow | null>(null);

  const rows = useMemo(() => (data ? buildRows(data.table) : []), [data]);
  const sources = useMemo(() => data?.sources ?? [], [data]);

  // E1 gives a file ID, key and version but no name, so the name comes from the workspace list.
  const sourceName = useMemo(() => {
    const byId = new Map(sources.map((source) => [source.id, source.display_name]));
    const byKey = new Map(sources.flatMap((source) => (source.source_key ? [[source.source_key, source.display_name] as const] : [])));
    return (entry: EvidenceEntry): string => {
      if (!entry.source) return "Entered by hand";
      const name = byId.get(entry.source.source_file_id) ?? (entry.source.source_key ? byKey.get(entry.source.source_key) : undefined);
      return `${name ?? entry.source.source_key ?? "Source file"}, version ${entry.source.revision_no}`;
    };
  }, [sources]);
  const rowSource = (row: EvidenceRow) => sourceName(row.entry);

  const { page: _page, entry: selectedId, ...filters } = view;
  const filtered = useMemo(() => filterRows(rows, filters, sourceName), [rows, filters, sourceName]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, view.page ?? 1), pages);
  const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const selected = selectedId ? (rows.find((row) => row.entry.id === selectedId) ?? null) : null;

  const setFilters = (next: Filters) => onViewChange(next);
  const select = (entryId: string | undefined) => {
    const { entry: _entry, ...rest } = view;
    onViewChange(entryId ? { ...rest, entry: entryId } : rest);
  };
  const goTo = (next: number) => onViewChange({ ...view, page: next });

  if (!data && loaded.status === "error") {
    if (hasCode(loaded.error, "not_found")) return <NotFoundScreen className="pt-16" />;
    return <ErrorState error={loaded.error} onRetry={loaded.refetch} className="pt-16" title="The evidence could not be loaded" />;
  }
  if (!data) {
    return (
      <div role="status" aria-label="Loading evidence" className="mx-auto w-full max-w-7xl space-y-5 px-6 py-8">
        <Skeleton className="h-8 w-56" />
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-24" />
          ))}
        </div>
        <ListSkeleton rows={5} />
      </div>
    );
  }
  const stats = evidenceStats(rows);
  const statusIs = (status: EvidenceStatusFilter) => filters.status === status && !filters.approval;
  const toggleStatus = (status: EvidenceStatusFilter) => setFilters(statusIs(status) ? {} : { status });
  const usedSources = [...new Map(rows.flatMap((row) => (row.entry.source ? [[row.entry.source.source_file_id, rowSource(row)] as const] : []))).entries()].map(
    ([value, label]) => ({ value, label }),
  );
  const people = [
    ...new Map(
      rows.flatMap((row) => [
        [row.entry.created_by.id, row.entry.created_by.display_name] as const,
        ...(row.entry.approval ? [[row.entry.approval.approved_by.id, row.entry.approval.approved_by.display_name] as const] : []),
      ]),
    ).entries(),
  ].map(([value, label]) => ({ value, label }));

  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-2xl font-semibold">Evidence</h2>
          <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
            Key terms read from the case's files, each traced to the passage it came from. Extracted values, lawyers'
            corrections and partner approvals are kept apart.
          </p>
        </div>
        {canCorrect ? (
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button variant="outline" onClick={() => setCorrecting({ row: null })}>
              <PencilLine aria-hidden /> Add a value
            </Button>
            <Button onClick={() => setExtracting(true)}>
              <FileSearch aria-hidden /> Extract from a file
            </Button>
          </div>
        ) : null}
      </header>

      <section aria-label="Evidence summary" className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="All entries" value={stats.total} hint="Everything on record" active={Object.keys(filters).length === 0} onClick={() => setFilters({})} />
        <Stat label="Extracted" value={stats.extracted} hint="Read from files" active={statusIs("extracted")} onClick={() => toggleStatus("extracted")} />
        <Stat label="Corrected" value={stats.corrections} hint="Entered by lawyers" active={statusIs("correction")} onClick={() => toggleStatus("correction")} />
        <Stat
          label="Awaiting approval"
          value={stats.pending}
          hint="Current, not approved"
          active={filters.approval === "pending"}
          onClick={() => setFilters(filters.approval === "pending" ? {} : { approval: "pending" })}
        />
        <Stat
          label="Approved"
          value={stats.approved}
          hint="By a partner"
          active={filters.approval === "approved"}
          onClick={() => setFilters(filters.approval === "approved" ? {} : { approval: "approved" })}
        />
        <Stat label="Needs attention" value={stats.attention} hint="Unknown, conflicting or outdated" active={statusIs("attention")} onClick={() => toggleStatus("attention")} />
      </section>

      {data.table.fields.length > 0 ? (
        <section aria-label="Fields" className="mt-4 grid gap-3 md:grid-cols-3">
          {data.table.fields.map((field) => (
            <button
              key={field.field_key}
              type="button"
              onClick={() => setFilters(filters.field === field.field_key ? {} : { field: field.field_key, status: "current" })}
              aria-pressed={filters.field === field.field_key}
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg border bg-paper px-4 py-3 text-left transition-colors hover:border-primary/40",
                filters.field === field.field_key && "border-primary/60 bg-accent/40",
              )}
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{fieldLabel(field.field_key)}</span>
                <span className="block text-xs text-muted-foreground">
                  {field.entries.length} {field.entries.length === 1 ? "entry" : "entries"}
                </span>
              </span>
              <span
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
                  field.status === "single" ? "border-success/25 bg-success-soft text-success" : "border-warning/25 bg-warning-soft text-warning",
                )}
              >
                {FIELD_STATUS_LABEL[field.status]}
              </span>
            </button>
          ))}
        </section>
      ) : null}

      <div className="mt-6">
        <EvidenceFilters filters={filters} onChange={setFilters} sources={usedSources} people={people} />
      </div>

      <div className="mt-4">
        {rows.length === 0 ? (
          <EmptyState
            icon={<ListChecks className="size-5" aria-hidden />}
            title="No evidence yet"
            action={
              canCorrect ? (
                <Button onClick={() => setExtracting(true)}>
                  <FileSearch aria-hidden /> Extract from a file
                </Button>
              ) : undefined
            }
          >
            {canCorrect
              ? "Run extraction on a source file to read its effective date, liability cap and notice period."
              : "Nothing has been extracted for this case yet. An editor or partner can run extraction."}
          </EmptyState>
        ) : filtered.length === 0 ? (
          <EmptyState
            title="Nothing matches these filters"
            action={
              <Button variant="outline" onClick={() => setFilters({})}>
                Clear filters
              </Button>
            }
          >
            {rows.length} {rows.length === 1 ? "entry is" : "entries are"} on record for this case.
          </EmptyState>
        ) : (
          <>
            <EvidenceTable rows={visible} selectedId={selectedId} onSelect={select} sourceLabel={rowSource} />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
              <p role="status">
                Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filtered.length)} of {filtered.length}
                {filtered.length !== rows.length ? ` (${rows.length} in all)` : ""}
              </p>
              {pages > 1 ? (
                <nav aria-label="Evidence pages" className="flex items-center gap-2">
                  <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => goTo(page - 1)}>
                    <ChevronLeft aria-hidden /> Previous
                  </Button>
                  <span>
                    Page {page} of {pages}
                  </span>
                  <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => goTo(page + 1)}>
                    Next <ChevronRight aria-hidden />
                  </Button>
                </nav>
              ) : null}
            </div>
          </>
        )}
      </div>

      <EvidenceDetailPanel
        caseId={caseId}
        row={selected}
        rows={rows}
        sourceName={rowSource}
        canCorrect={canCorrect}
        canApprove={canApprove}
        onClose={() => select(undefined)}
        onSelect={select}
        onCorrect={(row) => setCorrecting({ row })}
        onApprove={setApproving}
        onRevoke={setRevoking}
      />

      <ExtractionDialog caseId={caseId} open={extracting} onOpenChange={setExtracting} sources={sources} onExtracted={() => loaded.refetch()} />

      <EvidenceCorrectionDialog
        caseId={caseId}
        open={correcting !== null}
        onOpenChange={(open) => (open ? undefined : setCorrecting(null))}
        target={correcting?.row ?? null}
        onStale={loaded.refetch}
        onSaved={(entry) => {
          setCorrecting(null);
          toast.success("Correction saved", { description: "The original entry stays on record." });
          loaded.refetch();
          select(entry.id);
        }}
      />

      <EvidenceApprovalDialog
        caseId={caseId}
        entry={approving?.entry ?? null}
        source={approving ? rowSource(approving) : ""}
        onClose={() => setApproving(null)}
        onStale={loaded.refetch}
        onDone={() => {
          setApproving(null);
          toast.success("Value approved");
          loaded.refetch();
        }}
      />
      <EvidenceRevocationDialog
        caseId={caseId}
        entry={revoking?.entry ?? null}
        source={revoking ? rowSource(revoking) : ""}
        onClose={() => setRevoking(null)}
        onStale={loaded.refetch}
        onDone={() => {
          setRevoking(null);
          toast.success("Approval withdrawn");
          loaded.refetch();
        }}
      />
    </div>
  );
}
