import { ArrowLeft, GitBranchPlus, History } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState, ListSkeleton, NotFoundScreen } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { CreateBranchDialog } from "@/features/branches/CreateBranchDialog";
import { useCan, useCase } from "@/features/cases/CaseLayout";
import { api, hasCode, type Branch, type DocumentDetail, type RevisionKind, type RevisionSummary } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { BranchList } from "./BranchList";
import { KIND_OPTIONS, versionName } from "./labels";
import { RestoreDialog } from "./RestoreDialog";
import { RevisionPanel } from "./RevisionPanel";
import { useVersions } from "./useVersions";
import { VersionTimeline } from "./VersionTimeline";

/** What the page is showing; kept in the URL by the route. */
export interface HistorySelection {
  /** The branch whose history is listed; undefined for all branches. */
  branch: string | undefined;
  /** The version on show. */
  rev: string | undefined;
  /** The version it is compared with. */
  compare: string | undefined;
}

const ALL_KINDS = "all";
/** Enough to name any version the timeline refers to (D3 allows up to 200 per page). */
const LOOKUP_LIMIT = 200;

function HistoryBody({
  detail,
  selection,
  onChange,
}: {
  detail: DocumentDetail;
  selection: HistorySelection;
  onChange: (next: HistorySelection) => void;
}) {
  const caseId = detail.document.case_id;
  const docId = detail.document.id;
  const canEdit = useCan("doc.edit");
  /** Starts from D2 and follows what B2 and RS1 return, so the page does not reload after an action. */
  const [branches, setBranches] = useState<Branch[]>(detail.branches);
  const [kind, setKind] = useState<RevisionKind | typeof ALL_KINDS>(ALL_KINDS);
  const [restoring, setRestoring] = useState<RevisionSummary | null>(null);
  const [branchFrom, setBranchFrom] = useState<string | null>(null);

  const branchFilter = branches.some((b) => b.id === selection.branch) ? selection.branch : undefined;
  const timeline = useVersions(caseId, docId, {
    ...(branchFilter ? { branch_id: branchFilter } : {}),
    ...(kind !== ALL_KINDS ? { kind } : {}),
  });
  // Every version of the draft, to name the versions a row refers to and to offer comparisons.
  const lookup = useVersions(caseId, docId, { limit: LOOKUP_LIMIT });

  const known = useMemo(() => {
    const map = new Map<string, RevisionSummary>();
    for (const item of [...lookup.items, ...timeline.items]) map.set(item.revision.id, item.revision);
    return map;
  }, [lookup.items, timeline.items]);
  const nameOf = useCallback(
    (revisionId: string) => {
      const revision = known.get(revisionId);
      return revision ? versionName(revision).toLowerCase() : "an earlier version";
    },
    [known],
  );
  const all = useMemo(() => [...known.values()].sort((a, b) => b.revision_no - a.revision_no), [known]);
  const headOf = useCallback((branch: Branch) => known.get(branch.head_revision_id), [known]);

  const refreshBranches = useCallback(() => {
    api.branches.list(caseId, docId).then(
      ({ items }) => setBranches(items),
      () => undefined,
    );
  }, [caseId, docId]);
  const reloadLists = useCallback(() => {
    timeline.reload();
    lookup.reload();
  }, [timeline, lookup]);

  // The list can be long: bring the chosen version into view when it is above the screen.
  const panelRef = useRef<HTMLDivElement>(null);
  const shown = selection.rev;
  useEffect(() => {
    const panel = panelRef.current;
    if (shown && panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [shown]);

  const filtered = branches.find((b) => b.id === branchFilter);
  const starts = all.map((revision) => ({
    revisionId: revision.id,
    label: `${versionName(revision)} · ${revision.branch_name}${revision.change_note ? ` · ${revision.change_note}` : ""}`,
  }));

  return (
    <div className="mt-6 grid gap-8 lg:grid-cols-[23rem_minmax(0,1fr)]">
      <div className="min-w-0 space-y-8">
        <section aria-labelledby="branches-heading">
          <div className="flex items-center justify-between gap-2">
            <h3 id="branches-heading" className="eyebrow">
              Branches
            </h3>
            {canEdit ? (
              <Button
                size="sm"
                variant="outline"
                disabled={starts.length === 0}
                onClick={() =>
                  setBranchFrom(selection.rev ?? filtered?.head_revision_id ?? branches.find((b) => b.is_default)?.head_revision_id ?? "")
                }
              >
                <GitBranchPlus aria-hidden /> New branch
              </Button>
            ) : null}
          </div>
          <div className="mt-2.5">
            <BranchList
              caseId={caseId}
              docId={docId}
              branches={branches}
              selectedId={branchFilter}
              headOf={headOf}
              onSelect={(branch) => onChange({ ...selection, branch })}
            />
          </div>
        </section>

        <section aria-labelledby="versions-heading">
          <div className="flex items-center justify-between gap-2">
            <h3 id="versions-heading" className="eyebrow">
              {filtered ? (
                <>
                  Versions of <span className="font-mono normal-case tracking-normal">{filtered.name}</span>
                </>
              ) : (
                "Versions on all branches"
              )}
            </h3>
            <Select value={kind} onValueChange={(next) => setKind(next as RevisionKind | typeof ALL_KINDS)}>
              <SelectTrigger className="h-8 w-44 bg-paper text-xs" aria-label="Kind of version">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_KINDS}>All kinds</SelectItem>
                {KIND_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="mt-2.5">
            {timeline.status === "loading" ? (
              <div role="status" aria-label="Loading versions">
                <ListSkeleton rows={4} />
              </div>
            ) : timeline.status === "error" ? (
              <ErrorState error={timeline.error} onRetry={timeline.reload} title="The versions could not be loaded" />
            ) : timeline.items.length === 0 ? (
              <EmptyState icon={<History className="size-5" aria-hidden />} title="No versions of this kind">
                {kind === ALL_KINDS ? "This branch has no saved versions." : "Choose another kind, or show all kinds."}
              </EmptyState>
            ) : (
              <VersionTimeline
                items={timeline.items}
                branches={branches}
                selectedId={selection.rev}
                compareId={selection.compare}
                nameOf={nameOf}
                onSelect={(rev) => onChange({ ...selection, rev, compare: selection.compare === rev ? undefined : selection.compare })}
                hasMore={timeline.hasMore}
                loadingMore={timeline.loadingMore}
                loadMoreError={timeline.loadMoreError}
                onLoadMore={timeline.loadMore}
              />
            )}
          </div>
        </section>
      </div>

      <div ref={panelRef} className="min-w-0 scroll-mt-4">
        {selection.rev ? (
          <RevisionPanel
            caseId={caseId}
            docId={docId}
            title={detail.document.title}
            revisionId={selection.rev}
            compareId={selection.compare}
            others={all.filter((revision) => revision.id !== selection.rev)}
            canEdit={canEdit}
            nameOf={nameOf}
            onCompare={(compare, swap) =>
              onChange(swap && selection.compare ? { ...selection, rev: selection.compare, compare } : { ...selection, compare })
            }
            onRestore={setRestoring}
            onBranch={(revision) => setBranchFrom(revision.id)}
          />
        ) : (
          <EmptyState icon={<History className="size-5" aria-hidden />} title="Choose a version">
            Pick a version from the list to read it, compare it with another, download it as a Word document
            {canEdit ? ", start a branch from it or restore it." : "."}
          </EmptyState>
        )}
      </div>

      {canEdit ? (
        <>
          <RestoreDialog
            caseId={caseId}
            docId={docId}
            revision={restoring}
            branches={branches}
            defaultBranchId={branchFilter}
            onClose={() => setRestoring(null)}
            onOutdated={refreshBranches}
            onRestored={(result) => {
              setRestoring(null);
              setBranches((list) => list.map((b) => (b.id === result.branch.id ? result.branch : b)));
              reloadLists();
              toast.success(`${versionName(result.revision)} created on ${result.branch.name}`, {
                description: `It has the text of ${nameOf(result.restored_from_revision_id)}. Earlier versions are unchanged.`,
              });
              onChange({ ...selection, rev: result.revision.id, compare: undefined });
            }}
          />
          <CreateBranchDialog
            caseId={caseId}
            docId={docId}
            open={branchFrom !== null}
            onOpenChange={(open) => (open ? undefined : setBranchFrom(null))}
            starts={starts}
            defaultStart={branchFrom ?? undefined}
            onCreated={(branch) => {
              setBranchFrom(null);
              setBranches((list) => [...list, branch]);
              reloadLists();
              toast.success(`Branch ${branch.name} created`, { description: "Open it from the list to start working on it." });
              onChange({ ...selection, branch: branch.id });
            }}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * Version history of one draft: its branches (B1), the saved-version timeline (D3), one
 * version (D4), comparison (X1), export (D5), restore (RS1) and new branches (B2).
 */
export function HistoryScreen({
  docId,
  selection,
  onChange,
}: {
  docId: string;
  selection: HistorySelection;
  onChange: (next: HistorySelection) => void;
}) {
  const { detail: caseDetail } = useCase();
  const caseId = caseDetail.id;
  const document = useAsync((signal) => api.documents.get(caseId, docId, { signal }), [caseId, docId]);

  if (document.status === "loading") {
    return (
      <div role="status" aria-label="Loading version history" className="mx-auto w-full max-w-7xl space-y-4 px-6 py-8">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-80 max-w-full" />
        <Skeleton className="h-[24rem] w-full" />
      </div>
    );
  }
  if (document.status === "error") {
    if (hasCode(document.error, "not_found")) return <NotFoundScreen className="pt-16" />;
    return <ErrorState error={document.error} onRetry={document.refetch} className="pt-16" />;
  }

  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-8">
      <AppLink
        dest={{ to: "document", caseId, docId, ...(selection.branch ? { branch: selection.branch } : {}) }}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden /> Back to the draft
      </AppLink>
      <header className="mt-4">
        <p className="eyebrow">Version history</p>
        <h2 className="mt-1 text-2xl font-semibold break-words">{document.data.document.title}</h2>
        <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
          Every saved version of this draft. A version never changes once it is saved; restoring one adds a new version
          rather than rewriting the past.
        </p>
      </header>
      <HistoryBody detail={document.data} selection={selection} onChange={onChange} />
    </div>
  );
}
