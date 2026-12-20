import { ArrowLeft, BadgeCheck, CircleCheck, GitMerge, History, Loader2, RefreshCw, Send, Undo2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ErrorState, NotFoundScreen } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/features/auth/session";
import { useCan, useCase } from "@/features/cases/CaseLayout";
import { api, hasCode, type UserRef } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks/useAsync";
import { useMutation } from "@/lib/hooks/useMutation";
import type { ReviewTab } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { DocumentComparison } from "./DocumentComparison";
import { activeApproval, conflictCounts, previewOutdated } from "./model";
import { ApprovalStatusBadge, BranchPair, ReviewStateBadge, StaleReasons } from "./parts";
import { MergeConfirmationDialog, PartnerApprovalDialog, RequestChangesDialog, RevokeApprovalDialog, SubmitReviewDialog } from "./ReviewActionDialogs";
import { ReviewFeedbackPanel } from "./ReviewFeedbackPanel";
import { ThreeWayMergeView } from "./ThreeWayMergeView";

type CompareMode = "against_target" | "source_changes" | "target_changes" | "merge_result";
type DialogName = "submit" | "changes" | "approve" | "revoke" | "merge";

const TABS: { id: ReviewTab; label: string }[] = [
  { id: "changes", label: "Changes" },
  { id: "merge", label: "Merge and conflicts" },
  { id: "activity", label: "Feedback and approvals" },
];

/**
 * One review: the changes it proposes, the three-way merge with its conflicts, the feedback
 * and approvals, and the actions the signed-in person may take (V3–V9, X1–X4). Which
 * actions are offered comes from the permissions the server sent for this case; every
 * action is still decided by the server, and a refusal is shown with the way out.
 */
export function ReviewScreen({
  docId,
  reviewId,
  tab,
  conflictId,
  onTabChange,
  onConflictChange,
}: {
  docId: string;
  reviewId: string;
  tab: ReviewTab;
  conflictId: string | undefined;
  onTabChange: (tab: ReviewTab) => void;
  onConflictChange: (conflictId: string) => void;
}) {
  const { detail: caseDetail } = useCase();
  const caseId = caseDetail.id;
  const me = useMe();
  const canRequest = useCan("review.request");
  const canRequestChanges = useCan("review.request_changes");
  const canApprove = useCan("review.approve");
  const canEdit = useCan("doc.edit");
  const reviewRef = { caseId, documentId: docId, reviewId };

  const loaded = useAsync(
    async (signal) => {
      const [document, detail, history, versions] = await Promise.all([
        api.documents.get(caseId, docId, { signal }),
        api.reviews.get({ caseId, documentId: docId, reviewId }, { signal }),
        api.reviews.history({ caseId, documentId: docId, reviewId }, { signal }),
        api.documents.versions(caseId, docId, { limit: 200 }, { signal }),
      ]);
      const previewId = detail.data.current_preview_id;
      const preview = previewId ? await api.reviews.preview({ caseId, documentId: docId, reviewId }, previewId, { signal }) : null;
      const revisions = preview
        ? await Promise.all(
            [preview.preview.base_revision_id, preview.preview.left_revision_id, preview.preview.right_revision_id].map((id) =>
              api.documents.revision(caseId, docId, id, { signal }),
            ),
          )
        : null;
      return { document, detail: detail.data, history: history.items, versions: versions.items, preview, revisions };
    },
    [caseId, docId, reviewId],
  );

  // After an action the review is read again; the last result stays on screen meanwhile.
  const last = useRef<{ key: string; data: NonNullable<typeof loaded.data> } | null>(null);
  const key = `${caseId}:${docId}:${reviewId}`;
  if (loaded.status === "success") last.current = { key, data: loaded.data };
  const data = loaded.data ?? (last.current?.key === key ? last.current.data : undefined);

  const [dialog, setDialog] = useState<DialogName | null>(null);
  const [mode, setMode] = useState<CompareMode | null>(null);

  const prepare = useMutation(async (input: { targetVersion: number; sourceVersion: number }) => {
    const response = await api.reviews.createPreview(reviewRef, {
      expected_target_head_version: input.targetVersion,
      expected_source_head_version: input.sourceVersion,
    });
    for (const warning of response.warnings) toast.warning(warning.message);
    const open = conflictCounts(response.preview).unresolved;
    toast.success("Merge preview ready", { description: open === 0 ? "The drafts merge without conflicts." : `${open} ${open === 1 ? "conflict needs" : "conflicts need"} a decision.` });
    onTabChange("merge");
    loaded.refetch();
  });

  if (!data) {
    if (loaded.status === "error") {
      if (hasCode(loaded.error, "not_found")) return <NotFoundScreen className="pt-16" />;
      return <ErrorState error={loaded.error} onRetry={loaded.refetch} className="pt-16" title="This review could not be loaded" />;
    }
    return (
      <div role="status" aria-label="Loading review" className="mx-auto w-full max-w-[88rem] space-y-4 px-4 py-6 sm:px-6 lg:py-8">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-9 w-96 max-w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-[20rem] w-full" />
      </div>
    );
  }

  const { review, approvals } = data.detail;
  const branches = data.document.branches;
  const target = branches.find((branch) => branch.id === review.target_branch_id);
  const source = branches.find((branch) => branch.id === review.source_branch_id);
  const preview = data.preview?.preview ?? null;
  const [base, left, right] = data.revisions ?? [];
  const revisions = base && left && right ? { base, left, right } : null;
  const merged = review.state === "merged";
  const outdated = preview !== null && !merged && previewOutdated(preview, target, source);
  const approval = activeApproval(approvals);
  const counts = conflictCounts(preview);
  const numbers = new Map(data.versions.map((item) => [item.revision.id, item.revision.revision_no]));
  const versionName = (revisionId: string) => {
    const number = numbers.get(revisionId);
    return number !== undefined ? `Version ${number}` : `Version ${revisionId.slice(0, 8)}`;
  };

  const people = new Map<string, string>();
  const note = (user: UserRef | null | undefined) => {
    if (user) people.set(user.id, user.display_name);
  };
  note(me.user);
  note(review.requested_by);
  note(review.merged_by);
  note(preview?.created_by);
  for (const item of approvals) note(item.approved_by);
  for (const item of data.history) note(item.actor.user);
  for (const branch of branches) note(branch.created_by);
  for (const item of data.versions) note(item.revision.author);
  const nameOf = (userId: string) => people.get(userId) ?? "a member of the case";

  const ownRequestAsEditor = caseDetail.my_role === "editor" && review.requested_by.id === me.user.id;
  const canPrepare = canEdit && !merged && target !== undefined && source !== undefined;
  const runPrepare = () => (target && source ? void prepare.mutate({ targetVersion: target.head_version, sourceVersion: source.head_version }) : undefined);
  const approvable = review.state === "in_review" && preview !== null && !outdated && preview.is_complete;
  const whyNotApprovable =
    review.state !== "in_review"
      ? null
      : !preview
        ? "A merge preview must be prepared before this can be approved."
        : outdated
          ? "The preview is out of date; a new one is needed before approval."
          : !preview.is_complete
            ? `${counts.unresolved} ${counts.unresolved === 1 ? "conflict is" : "conflicts are"} still unresolved.`
            : null;

  const guidance = merged
    ? `Merged by ${review.merged_by?.display_name ?? "a partner"}${review.merged_at ? ` on ${formatDateTime(review.merged_at)}` : ""}. This review is now a record and cannot be changed.`
    : review.state === "draft"
      ? "This review is a draft. Send it for review when the source branch is ready."
      : review.state === "changes_requested"
        ? `Changes were requested. ${review.requested_by.display_name} updates the source branch, saves a version and sends it for review again.`
        : review.state === "approved"
          ? "A partner has approved the combined text. A partner can now merge it, as long as nothing has changed since."
          : (whyNotApprovable ?? "The combined text is ready for a partner to approve.");

  const modes: { id: CompareMode; label: string; from: string; to: string; fromLabel: string; toLabel: string }[] = [];
  const againstFrom = merged && preview ? preview.left_revision_id : target?.head_revision_id;
  const againstTo = merged && preview ? preview.right_revision_id : source?.head_revision_id;
  if (againstFrom && againstTo) {
    modes.push({ id: "against_target", label: merged ? "Source against target, as merged" : "Source draft against the target draft", from: againstFrom, to: againstTo, fromLabel: `Target: ${target?.name ?? "branch"}`, toLabel: `Source: ${source?.name ?? "branch"}` });
  }
  if (preview) {
    modes.push(
      { id: "source_changes", label: "What the source draft changed since the shared start", from: preview.base_revision_id, to: preview.right_revision_id, fromLabel: "Base: shared starting version", toLabel: `Source: ${source?.name ?? "branch"}` },
      { id: "target_changes", label: "What the target draft changed since the shared start", from: preview.base_revision_id, to: preview.left_revision_id, fromLabel: "Base: shared starting version", toLabel: `Target: ${target?.name ?? "branch"}` },
    );
  }
  if (merged && review.merge_revision_id && preview) {
    modes.push({ id: "merge_result", label: "What the merge changed in the target draft", from: preview.left_revision_id, to: review.merge_revision_id, fromLabel: "Target before the merge", toLabel: "Merged version" });
  }
  const current = modes.find((item) => item.id === mode) ?? modes[0];

  const done = (message: string, description?: string) => {
    setDialog(null);
    toast.success(message, description ? { description } : undefined);
    loaded.refetch();
  };

  return (
    <div className="mx-auto w-full max-w-[88rem] px-4 py-6 sm:px-6 lg:py-8">
      <AppLink dest={{ to: "reviews", caseId }} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> All reviews
      </AppLink>

      <header className="mt-4 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <p className="eyebrow">Review · {data.document.document.title}</p>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <h2 className="page-title break-words">{review.title}</h2>
            <ReviewStateBadge state={review.state} />
            {loaded.status === "loading" ? <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Refreshing" /> : null}
          </div>
          <BranchPair source={source?.name ?? "Unknown branch"} target={target?.name ?? "Unknown branch"} className="mt-2" />
          <p className="mt-2 text-sm text-muted-foreground">
            Requested by {review.requested_by.display_name} on {formatDateTime(review.created_at)}
          </p>
          {review.description ? <p className="mt-3 max-w-3xl text-sm leading-relaxed break-words">{review.description}</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {(review.state === "draft" || review.state === "changes_requested") && canRequest ? (
            <Button onClick={() => setDialog("submit")}>
              <Send aria-hidden /> {review.state === "draft" ? "Send for review" : "Send for review again"}
            </Button>
          ) : null}
          {review.state === "in_review" && canRequestChanges ? (
            <Button variant="outline" disabled={ownRequestAsEditor} onClick={() => setDialog("changes")}>
              <Undo2 aria-hidden /> Request changes
            </Button>
          ) : null}
          {review.state === "in_review" && canApprove ? (
            <Button disabled={!approvable} onClick={() => setDialog("approve")}>
              <BadgeCheck aria-hidden /> Approve
            </Button>
          ) : null}
          {review.state === "approved" && canApprove && approval ? (
            <>
              <Button variant="outline" onClick={() => setDialog("revoke")}>
                <Undo2 aria-hidden /> Withdraw approval
              </Button>
              <Button onClick={() => setDialog("merge")}>
                <GitMerge aria-hidden /> Merge
              </Button>
            </>
          ) : null}
          {merged && review.merge_revision_id ? (
            <AppLink dest={{ to: "history", caseId, docId, rev: review.merge_revision_id, ...(target ? { branch: target.id } : {}) }} className={buttonVariants({ variant: "outline" })}>
              <History aria-hidden /> Open the merged version
            </AppLink>
          ) : null}
        </div>
      </header>

      <section
        aria-label="Where this review stands"
        className={cn("mt-5 panel p-4", merged && "border-success/30")}
      >
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex min-w-0 gap-3">
            {merged ? <CircleCheck className="mt-0.5 size-5 shrink-0 text-success" aria-hidden /> : null}
            <div className="min-w-0">
              <p className="text-sm">{guidance}</p>
              {review.state === "in_review" && canRequestChanges && ownRequestAsEditor ? (
                <p className="mt-1 text-xs text-muted-foreground">You opened this review, so another member has to review it: an editor cannot send back their own request.</p>
              ) : null}
              {!canApprove && (review.state === "in_review" || review.state === "approved") ? (
                <p className="mt-1 text-xs text-muted-foreground">Approval and the merge are for partners on this case.</p>
              ) : null}
            </div>
          </div>
          <dl className="grid shrink-0 grid-cols-3 gap-x-6 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Latest source</dt>
              <dd>{source ? versionName(source.head_revision_id) : "Unknown"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Conflicts</dt>
              <dd>{!preview ? "No preview" : outdated ? "Out of date" : counts.total === 0 ? "None" : `${counts.unresolved} open of ${counts.total}`}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Approval</dt>
              <dd className="mt-0.5">
                <ApprovalStatusBadge approval={approval ?? approvals.find((item) => item.status === "consumed") ?? null} />
              </dd>
            </div>
          </dl>
        </div>
        {approval?.stale ? (
          <div role="alert" className="mt-4 rounded-md border border-warning/25 bg-warning-soft px-3.5 py-3 text-sm">
            <p className="font-medium text-warning">The approval by {approval.approved_by.display_name} no longer matches the drafts and cannot be used to merge</p>
            <div className="mt-1 text-foreground/90">
              <StaleReasons approval={approval} />
            </div>
          </div>
        ) : null}
        {canPrepare && (!preview || outdated) ? (
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4">
            <Button variant="outline" onClick={runPrepare} disabled={prepare.pending}>
              {prepare.pending ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
              {preview ? "Prepare a new merge preview" : "Prepare merge preview"}
            </Button>
            <p className="text-xs text-muted-foreground">Compares the latest saved versions of both branches.</p>
          </div>
        ) : null}
      </section>

      <div role="tablist" aria-label="Review sections" className="mt-6 flex gap-1 overflow-x-auto border-b">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`review-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls="review-panel"
            onClick={() => onTabChange(item.id)}
            className={cn(
              "-mb-px border-b-2 px-3 py-2.5 text-sm whitespace-nowrap transition-colors",
              tab === item.id ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
            )}
          >
            {item.label}
            {item.id === "merge" && counts.unresolved > 0 && !outdated ? (
              <span className="ml-2 rounded-[5px] border border-warning/25 bg-warning-soft px-1.5 py-0.5 text-xs font-medium text-warning">{counts.unresolved}</span>
            ) : null}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="review-panel" aria-labelledby={`review-tab-${tab}`} className="mt-6">
        {tab === "changes" ? (
          current ? (
            <div className="space-y-4">
              {modes.length > 1 ? (
                <div className="max-w-xl space-y-1.5">
                  <Label htmlFor="compare-mode" className="text-xs text-muted-foreground">
                    Compare
                  </Label>
                  <Select value={current.id} onValueChange={(next) => setMode(next as CompareMode)}>
                    <SelectTrigger id="compare-mode" className="w-full bg-paper">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {modes.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <DocumentComparison caseId={caseId} docId={docId} fromId={current.from} toId={current.to} fromLabel={current.fromLabel} toLabel={current.toLabel} />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">The branches of this review could not be found.</p>
          )
        ) : tab === "merge" ? (
          <ThreeWayMergeView
            caseId={caseId}
            reviewRef={reviewRef}
            review={review}
            target={target}
            source={source}
            preview={preview}
            result={data.preview?.result.content ?? null}
            revisions={revisions}
            outdated={outdated}
            canEdit={canEdit}
            preparing={prepare.pending}
            prepareError={prepare.error}
            onPrepare={runPrepare}
            onReload={loaded.refetch}
            nameOf={nameOf}
            selectedConflictId={conflictId}
            onSelectConflict={onConflictChange}
            onResolved={(response) => {
              toast.success("Decision saved", {
                description: response.invalidated_approval_id
                  ? "The combined text changed, so the earlier approval no longer applies."
                  : response.preview.is_complete
                    ? "Every conflict is decided. The combined text can now be approved."
                    : undefined,
              });
              loaded.refetch();
            }}
          />
        ) : (
          <ReviewFeedbackPanel caseId={caseId} review={review} history={data.history} approvals={approvals} source={source} target={target} versionName={versionName} />
        )}
      </div>

      <SubmitReviewDialog reviewRef={reviewRef} review={review} open={dialog === "submit"} onClose={() => setDialog(null)} onReload={loaded.refetch} onDone={() => done("Sent for review")} />
      <RequestChangesDialog reviewRef={reviewRef} review={review} open={dialog === "changes"} onClose={() => setDialog(null)} onReload={loaded.refetch} onDone={() => done("Changes requested", `${review.requested_by.display_name} can now update the draft.`)} />
      {preview ? (
        <PartnerApprovalDialog
          reviewRef={reviewRef}
          review={review}
          open={dialog === "approve"}
          onClose={() => setDialog(null)}
          onReload={loaded.refetch}
          preview={preview}
          versionName={versionName}
          sourceName={source?.name ?? "source"}
          targetName={target?.name ?? "target"}
          onDone={() => done("Approved", "The review can now be merged.")}
        />
      ) : null}
      {approval ? (
        <RevokeApprovalDialog reviewRef={reviewRef} review={review} open={dialog === "revoke"} onClose={() => setDialog(null)} onReload={loaded.refetch} approval={approval} onDone={() => done("Approval withdrawn")} />
      ) : null}
      <MergeConfirmationDialog
        caseId={caseId}
        reviewRef={reviewRef}
        review={review}
        open={dialog === "merge"}
        onClose={() => setDialog(null)}
        onReload={loaded.refetch}
        approval={approval}
        preview={preview}
        target={target}
        source={source}
        versionName={versionName}
        onDone={(response) =>
          done(`Merged as version ${response.merge_revision.revision_no}`, `${response.target_branch.name} now has the combined text${response.carried_comment_ids.length > 0 ? `; ${response.carried_comment_ids.length} open comments came with it` : ""}.`)
        }
      />
    </div>
  );
}
