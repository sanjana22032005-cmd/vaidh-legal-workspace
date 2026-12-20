import { GitPullRequestArrow, Plus, X } from "lucide-react";
import { useState } from "react";
import { EmptyState, ErrorState, ListSkeleton, NotFoundScreen } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/features/auth/session";
import { useCan, useCase } from "@/features/cases/CaseLayout";
import { hasCode, type ReviewRequest, type ReviewState } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { REVIEW_STATES, STATE_LABEL, activeApproval, conflictCounts, previewOutdated, waitingOnMe } from "./model";
import { ApprovalStatusBadge, BranchPair, ReviewStateBadge } from "./parts";
import { ReviewRequestDialog } from "./ReviewRequestDialog";
import { useCaseReviews, type ReviewItem } from "./useCaseReviews";

const ALL = "all";

export interface ReviewsView {
  state?: ReviewState;
  /** Only reviews waiting on the signed-in person. */
  mine?: boolean;
  doc?: string;
  branch?: string;
  /** User ID of the requester. */
  by?: string;
}

function Stat({ label, value, hint, active, onClick }: { label: string; value: number; hint: string; active: boolean; onClick: () => void }) {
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

function Pick({
  id,
  label,
  value,
  onChange,
  options,
  allLabel,
}: {
  id: string;
  label: string;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  options: { value: string; label: string }[];
  allLabel: string;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Select value={value ?? ALL} onValueChange={(next) => onChange(next === ALL ? undefined : next)}>
        <SelectTrigger id={id} className="w-full bg-paper">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{allLabel}</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function ReviewRow({ caseId, item, versionName, mine }: { caseId: string; item: ReviewItem; versionName: (revisionId: string) => string; mine: boolean }) {
  const { review, preview } = item;
  const counts = conflictCounts(preview);
  const approval = activeApproval(item.approvals) ?? item.approvals.find((entry) => entry.status === "consumed") ?? null;
  const outdated = preview && review.state !== "merged" ? previewOutdated(preview, item.target, item.source) : false;
  return (
    <li className="rounded-lg border bg-paper p-4 shadow-sheet">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <AppLink
            dest={{ to: "review", caseId, docId: review.document_id, reviewId: review.id }}
            className="font-serif text-lg font-semibold underline-offset-4 hover:underline"
          >
            {review.title}
          </AppLink>
          <p className="mt-0.5 truncate text-sm text-muted-foreground">{item.document.title}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {mine ? <span className="rounded-full border border-brass/40 px-2.5 py-0.5 text-xs font-medium">Waiting on you</span> : null}
          <ReviewStateBadge state={review.state} />
        </div>
      </div>
      <BranchPair source={item.source?.name ?? "Unknown branch"} target={item.target?.name ?? "Unknown branch"} className="mt-3" />
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Requested by</dt>
          <dd className="truncate">{review.requested_by.display_name}</dd>
          <dd className="text-xs text-muted-foreground">Opened {formatDateTime(review.created_at)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{review.state === "merged" ? "Merged" : "Last change"}</dt>
          <dd>{formatDateTime(review.merged_at ?? review.updated_at)}</dd>
          <dd className="text-xs text-muted-foreground">
            {review.state === "merged" && review.merge_revision_id
              ? `Result: ${versionName(review.merge_revision_id)}`
              : item.source
                ? `Latest source: ${versionName(item.source.head_revision_id)}`
                : ""}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Conflicts</dt>
          <dd>
            {!preview
              ? "No merge preview yet"
              : outdated
                ? "Preview out of date"
                : counts.total === 0
                  ? "None"
                  : counts.unresolved > 0
                    ? `${counts.unresolved} of ${counts.total} unresolved`
                    : `${counts.total} resolved`}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Partner approval</dt>
          <dd className="mt-0.5">
            <ApprovalStatusBadge approval={approval} />
          </dd>
          {approval ? <dd className="mt-0.5 truncate text-xs text-muted-foreground">{approval.approved_by.display_name}</dd> : null}
        </div>
      </dl>
    </li>
  );
}

/**
 * Reviews across the case: who asked for which branch to go into which, where each stands,
 * how many conflicts are open and whether a partner approval is in force. Everything shown
 * is read from the API; "waiting on you" is only a sorting hint.
 */
export function ReviewDashboard({
  view,
  onViewChange,
  onOpenReview,
}: {
  view: ReviewsView;
  onViewChange: (next: ReviewsView) => void;
  /** After a review is created: go to it. */
  onOpenReview: (review: ReviewRequest) => void;
}) {
  const { detail } = useCase();
  const caseId = detail.id;
  const me = useMe();
  const canRequest = useCan("review.request");
  const loaded = useCaseReviews(caseId);
  const [creating, setCreating] = useState(false);

  if (loaded.status === "loading") {
    return (
      <div role="status" aria-label="Loading reviews" className="mx-auto w-full max-w-7xl space-y-5 px-6 py-8">
        <Skeleton className="h-8 w-56" />
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-24" />
          ))}
        </div>
        <ListSkeleton rows={3} />
      </div>
    );
  }
  if (loaded.status === "error") {
    if (hasCode(loaded.error, "not_found")) return <NotFoundScreen className="pt-16" />;
    return <ErrorState error={loaded.error} onRetry={loaded.refetch} className="pt-16" title="The reviews could not be loaded" />;
  }

  const { items, drafts, versionName } = loaded.data;
  const who = { id: me.user.id, role: detail.my_role, permissions: detail.my_permissions };
  const isMine = (item: ReviewItem) => waitingOnMe(item.review, who);
  const count = (state: ReviewState) => items.filter((item) => item.review.state === state).length;
  const filtered = items.filter(
    (item) =>
      (!view.state || item.review.state === view.state) &&
      (!view.mine || isMine(item)) &&
      (!view.doc || item.review.document_id === view.doc) &&
      (!view.branch || item.review.source_branch_id === view.branch || item.review.target_branch_id === view.branch) &&
      (!view.by || item.review.requested_by.id === view.by),
  );
  const set = (patch: Partial<Record<keyof ReviewsView, string | boolean | undefined>>) => {
    const next: Record<string, unknown> = { ...view, ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined || next[key] === false) delete next[key];
    onViewChange(next as ReviewsView);
  };
  const only = (state: ReviewState) => onViewChange(view.state === state && !view.mine ? {} : { state });
  const active = Object.keys(view).length > 0;
  const branchOptions = drafts
    .filter((draft) => !view.doc || draft.document.id === view.doc)
    .flatMap((draft) => draft.branches.map((branch) => ({ value: branch.id, label: drafts.length > 1 && !view.doc ? `${branch.name} · ${draft.document.title}` : branch.name })));
  const people = [...new Map(items.map((item) => [item.review.requested_by.id, item.review.requested_by.display_name])).entries()].map(([value, label]) => ({ value, label }));

  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-2xl font-semibold">Reviews</h2>
          <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
            Requests to bring the changes on one branch of a draft into another. A partner approves the exact combined
            text before anything is merged.
          </p>
        </div>
        {canRequest ? (
          <Button className="shrink-0" onClick={() => setCreating(true)}>
            <Plus aria-hidden /> New review request
          </Button>
        ) : null}
      </header>

      <section aria-label="Review summary" className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Waiting on you" value={items.filter(isMine).length} hint="Your turn to act" active={view.mine === true} onClick={() => onViewChange(view.mine ? {} : { mine: true })} />
        <Stat label="Drafts" value={count("draft")} hint="Not yet sent for review" active={view.state === "draft" && !view.mine} onClick={() => only("draft")} />
        <Stat label="In review" value={count("in_review")} hint="Awaiting partner approval" active={view.state === "in_review" && !view.mine} onClick={() => only("in_review")} />
        <Stat label="Changes requested" value={count("changes_requested")} hint="Sent back to the requester" active={view.state === "changes_requested" && !view.mine} onClick={() => only("changes_requested")} />
        <Stat label="Approved" value={count("approved")} hint="Ready to merge" active={view.state === "approved" && !view.mine} onClick={() => only("approved")} />
        <Stat label="Merged" value={count("merged")} hint="Completed" active={view.state === "merged" && !view.mine} onClick={() => only("merged")} />
      </section>

      <section aria-label="Filter reviews" className="mt-6 rounded-lg border bg-paper p-4 shadow-sheet">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Pick id="reviews-state" label="Status" value={view.state} onChange={(value) => set({ state: value })} allLabel="Any status" options={REVIEW_STATES.map((state) => ({ value: state, label: STATE_LABEL[state] }))} />
          <Pick id="reviews-doc" label="Draft" value={view.doc} onChange={(value) => set({ doc: value, branch: undefined })} allLabel="All drafts" options={drafts.map((draft) => ({ value: draft.document.id, label: draft.document.title }))} />
          <Pick id="reviews-branch" label="Branch" value={view.branch} onChange={(value) => set({ branch: value })} allLabel="Any branch" options={branchOptions} />
          <Pick id="reviews-by" label="Requested by" value={view.by} onChange={(value) => set({ by: value })} allLabel="Anyone" options={people} />
        </div>
        {active ? (
          <div className="mt-3 flex justify-end">
            <Button variant="ghost" size="sm" onClick={() => onViewChange({})}>
              <X aria-hidden /> Clear filters
            </Button>
          </div>
        ) : null}
      </section>

      <div className="mt-4">
        {items.length === 0 ? (
          <EmptyState
            icon={<GitPullRequestArrow className="size-5" aria-hidden />}
            title="No reviews yet"
            action={
              canRequest ? (
                <Button onClick={() => setCreating(true)}>
                  <Plus aria-hidden /> New review request
                </Button>
              ) : undefined
            }
          >
            {canRequest
              ? "When a branch of a draft is ready, open a review to have it checked and merged."
              : "No one has asked for a review in this case yet."}
          </EmptyState>
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No reviews match"
            action={
              <Button variant="outline" onClick={() => onViewChange({})}>
                Clear filters
              </Button>
            }
          >
            {items.length} {items.length === 1 ? "review is" : "reviews are"} on record for this case.
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {filtered.map((item) => (
              <ReviewRow key={item.review.id} caseId={caseId} item={item} mine={isMine(item)} versionName={(revisionId) => versionName(item.document.id, revisionId)} />
            ))}
          </ul>
        )}
      </div>

      <ReviewRequestDialog
        caseId={caseId}
        open={creating}
        onOpenChange={setCreating}
        drafts={drafts}
        defaultDocId={view.doc}
        onCreated={(review) => {
          setCreating(false);
          onOpenReview(review);
        }}
      />
    </div>
  );
}
