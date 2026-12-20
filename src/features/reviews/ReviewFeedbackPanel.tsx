import { MessageSquareText } from "lucide-react";
import { AppLink } from "@/components/nav/AppLink";
import { buttonVariants } from "@/components/ui/button";
import type { Approval, Branch, ReviewHistoryItem, ReviewRequest } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { mismatchLabel, stateLabel } from "./model";
import { ApprovalStatusBadge, StaleReasons } from "./parts";

/** One move in the review's life, in words. */
function describe(item: ReviewHistoryItem): string {
  const who = item.actor.kind === "user" ? (item.actor.user?.display_name ?? "Someone") : null;
  if (!who) {
    return `The approval was set aside automatically${item.cause ? `: ${mismatchLabel(item.cause).toLowerCase()}` : ""}. The review returned to “${stateLabel(item.to ?? "")}”.`;
  }
  if (item.from === null && item.to === "draft") return `${who} opened the review`;
  if (item.to === "in_review" && item.from === "draft") return `${who} sent it for review`;
  if (item.to === "in_review" && item.from === "changes_requested") return `${who} sent an updated draft for review`;
  if (item.to === "changes_requested") return `${who} requested changes`;
  if (item.to === "approved") return `${who} approved the combined text`;
  if (item.to === "merged") return `${who} merged the drafts`;
  if (item.from === "approved" && item.to === "in_review") return `${who} withdrew the approval`;
  return `${who} moved the review from “${stateLabel(item.from ?? "")}” to “${stateLabel(item.to ?? "")}”`;
}

/**
 * V9 and V3 · what has happened on the review: who sent it, who sent it back and why, each
 * approval and what became of it. Comments on the wording itself are made in the draft.
 */
export function ReviewFeedbackPanel({
  caseId,
  review,
  history,
  approvals,
  source,
  target,
  versionName,
}: {
  caseId: string;
  review: ReviewRequest;
  history: ReviewHistoryItem[];
  approvals: Approval[];
  source: Branch | undefined;
  target: Branch | undefined;
  versionName: (revisionId: string) => string;
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
      <section aria-label="Activity">
        <h3 className="eyebrow">Activity and feedback</h3>
        {history.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Nothing has been recorded for this review yet.</p>
        ) : (
          <ol className="mt-3 space-y-0">
            {history.map((item, index) => (
              <li key={`${item.at}:${index}`} className="relative border-l pb-5 pl-5 last:pb-0">
                <span
                  className={cn(
                    "absolute top-1.5 -left-[5px] size-2.5 rounded-full border bg-paper",
                    item.to === "changes_requested" && "border-warning bg-warning",
                    (item.to === "approved" || item.to === "merged") && "border-success bg-success",
                    item.actor.kind === "system" && "border-warning bg-warning-soft",
                  )}
                  aria-hidden
                />
                <p className="text-sm">{describe(item)}</p>
                <p className="text-xs text-muted-foreground">{formatDateTime(item.at)}</p>
                {item.reason ? (
                  <blockquote className="mt-2 rounded-md border-l-2 border-brass bg-secondary/40 px-3.5 py-2.5 text-sm break-words">{item.reason}</blockquote>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </section>

      <div className="space-y-6">
        <section aria-label="Approvals">
          <h3 className="eyebrow">Partner approvals</h3>
          {approvals.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">No partner has approved this review yet.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {approvals.map((approval) => (
                <li key={approval.id} className="rounded-lg border bg-paper p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium">{approval.approved_by.display_name}</p>
                    <ApprovalStatusBadge approval={approval} />
                  </div>
                  <p className="text-xs text-muted-foreground">{formatDateTime(approval.created_at)}</p>
                  <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Source</dt>
                    <dd>{versionName(approval.right_revision_id)}</dd>
                    <dt className="text-muted-foreground">Target</dt>
                    <dd>{versionName(approval.left_revision_id)}</dd>
                    <dt className="text-muted-foreground">Base</dt>
                    <dd>{versionName(approval.base_revision_id)}</dd>
                    <dt className="text-muted-foreground">Text</dt>
                    <dd className="font-mono break-all">{approval.result_hash.slice(0, 16)}…</dd>
                    {approval.merge_revision_id ? (
                      <>
                        <dt className="text-muted-foreground">Merged as</dt>
                        <dd>{versionName(approval.merge_revision_id)}</dd>
                      </>
                    ) : null}
                  </dl>
                  {approval.status_reason && approval.status !== "consumed" ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {mismatchLabel(approval.status_reason)}
                      {approval.status_changed_at ? `, ${formatDateTime(approval.status_changed_at)}` : ""}
                    </p>
                  ) : null}
                  {approval.stale ? (
                    <div className="mt-2 rounded-md border border-warning/25 bg-warning-soft px-3 py-2 text-xs">
                      <p className="font-medium text-warning">Out of date: it cannot be used to merge</p>
                      <div className="mt-1">
                        <StaleReasons approval={approval} />
                      </div>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Comments" className="rounded-lg border bg-paper p-4">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <MessageSquareText className="size-4" aria-hidden /> Comments on the wording
          </h3>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Comments are attached to paragraphs in the draft itself. {review.state === "merged" ? "Open comments on the source branch were carried over to the target branch by the merge." : "Open comments on the source branch are carried over to the target branch when the review is merged."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {source ? (
              <AppLink dest={{ to: "document", caseId, docId: review.document_id, branch: source.id }} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Open the source draft
              </AppLink>
            ) : null}
            {target ? (
              <AppLink dest={{ to: "document", caseId, docId: review.document_id, branch: target.id }} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Open the target draft
              </AppLink>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}
