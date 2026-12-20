import { GitMerge } from "lucide-react";
import { StatusBadge } from "@/components/data/badges";
import { EmptyState, ErrorState, ListSkeleton, NotFoundScreen } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCase } from "@/features/cases/CaseLayout";
import { hasCode } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { BranchPair } from "./parts";
import { useCaseReviews } from "./useCaseReviews";

/**
 * Completed merges in the case, newest first. Each is a merged review (V2, V3): the two
 * branches, the version they started from, the version the merge produced, who asked, who
 * approved and who merged. A record only: nothing here can be edited.
 */
export function MergeHistoryScreen() {
  const { detail } = useCase();
  const caseId = detail.id;
  const loaded = useCaseReviews(caseId);

  if (loaded.status === "loading") {
    return (
      <div role="status" aria-label="Loading merge history" className="mx-auto w-full max-w-7xl space-y-5 px-6 py-8">
        <Skeleton className="h-8 w-56" />
        <ListSkeleton rows={3} />
      </div>
    );
  }
  if (loaded.status === "error") {
    if (hasCode(loaded.error, "not_found")) return <NotFoundScreen className="pt-16" />;
    return <ErrorState error={loaded.error} onRetry={loaded.refetch} className="pt-16" title="The merge history could not be loaded" />;
  }

  const merges = loaded.data.items
    .filter((item) => item.review.state === "merged")
    .sort((a, b) => (b.review.merged_at ?? "").localeCompare(a.review.merged_at ?? ""));

  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-8">
      <header>
        <h2 className="text-2xl font-semibold">Merge history</h2>
        <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
          Every completed merge in this case: which branch went into which, on whose approval, and the version it
          produced. These are records and cannot be changed.
        </p>
      </header>

      <div className="mt-6">
        {merges.length === 0 ? (
          <EmptyState
            icon={<GitMerge className="size-5" aria-hidden />}
            title="Nothing has been merged yet"
            action={
              <AppLink dest={{ to: "reviews", caseId }} className={buttonVariants({ variant: "outline" })}>
                Go to reviews
              </AppLink>
            }
          >
            A merge appears here once a partner has approved a review and merged it.
          </EmptyState>
        ) : (
          <ol className="space-y-3">
            {merges.map(({ review, document, source, target, approvals }) => {
              const used = approvals.find((approval) => approval.status === "consumed") ?? null;
              const name = (revisionId: string) => loaded.data.versionName(document.id, revisionId);
              return (
                <li key={review.id} className="rounded-lg border bg-paper p-4 shadow-sheet sm:p-5">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="truncate text-sm text-muted-foreground">{document.title}</p>
                      <h3 className="font-serif text-lg font-semibold break-words">{review.title}</h3>
                    </div>
                    <StatusBadge tone="primary" icon={<GitMerge aria-hidden />} className="shrink-0 self-start">
                      Merged
                    </StatusBadge>
                  </div>
                  <BranchPair source={source?.name ?? "Unknown branch"} target={target?.name ?? "Unknown branch"} className="mt-3" />

                  <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <dt className="text-xs text-muted-foreground">Base version</dt>
                      <dd>{used ? name(used.base_revision_id) : "Not recorded"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Merged versions</dt>
                      <dd>{used ? `${name(used.right_revision_id)} into ${name(used.left_revision_id)}` : "Not recorded"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Resulting version</dt>
                      <dd className="font-medium">{review.merge_revision_id ? name(review.merge_revision_id) : "Not recorded"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Merged</dt>
                      <dd>{review.merged_at ? formatDateTime(review.merged_at) : "Not recorded"}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">Requested by</dt>
                      <dd className="truncate">{review.requested_by.display_name}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">Approved by</dt>
                      <dd className="truncate">{used ? used.approved_by.display_name : "Not recorded"}</dd>
                      {used ? <dd className="text-xs text-muted-foreground">{formatDateTime(used.created_at)}</dd> : null}
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">Merged by</dt>
                      <dd className="truncate">{review.merged_by?.display_name ?? "Not recorded"}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">Review</dt>
                      <dd>
                        <AppLink dest={{ to: "review", caseId, docId: document.id, reviewId: review.id, tab: "activity" }} className="underline underline-offset-4 hover:no-underline">
                          Open the review
                        </AppLink>
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-4 flex flex-wrap gap-2 border-t pt-4">
                    {review.merge_revision_id && used ? (
                      <AppLink
                        dest={{ to: "history", caseId, docId: document.id, rev: review.merge_revision_id, compare: used.left_revision_id, ...(target ? { branch: target.id } : {}) }}
                        className={buttonVariants({ variant: "outline", size: "sm" })}
                      >
                        See what the merge changed
                      </AppLink>
                    ) : null}
                    <AppLink dest={{ to: "review", caseId, docId: document.id, reviewId: review.id, tab: "merge" }} className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Conflicts and decisions
                    </AppLink>
                    <AppLink dest={{ to: "history", caseId, docId: document.id, ...(target ? { branch: target.id } : {}) }} className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}>
                      Version history
                    </AppLink>
                    <AppLink dest={{ to: "document", caseId, docId: document.id, ...(target ? { branch: target.id } : {}) }} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                      Open the draft
                    </AppLink>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
