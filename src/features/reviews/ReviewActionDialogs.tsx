import { Check, Loader2, X } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AppLink } from "@/components/nav/AppLink";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  api,
  hasCode,
  type Approval,
  type Branch,
  type CreateApprovalResponse,
  type ExecuteMergeResponse,
  type MergePreview,
  type ReviewRef,
  type ReviewRequest,
  type RevokeApprovalResponse,
} from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";
import { cn } from "@/lib/utils";
import { conflictCounts, stateLabel } from "./model";
import { BranchPair, ProblemNotice, StaleReasons } from "./parts";

function Facts({ items }: { items: [label: string, value: ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-md border bg-secondary/40 p-3.5 text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

interface Common {
  reviewRef: ReviewRef;
  review: ReviewRequest;
  open: boolean;
  onClose: () => void;
  /** Reload the review; used after a call was refused because the page was out of date. */
  onReload: () => void;
}

/** V4 · send a draft, or an updated one, for review. */
export function SubmitReviewDialog({ reviewRef, review, open, onClose, onReload, onDone }: Common & { onDone: (review: ReviewRequest) => void }) {
  const [note, setNote] = useState("");
  const again = review.state === "changes_requested";
  const submit = useMutation(async (text: string) =>
    onDone(await api.reviews.submit(reviewRef, { expected_state_version: review.state_version, ...(text ? { note: text } : {}) })),
  );
  const { reset } = submit;
  useEffect(() => {
    if (!open) return;
    setNote("");
    reset();
  }, [open, reset]);

  return (
    <Dialog open={open} onOpenChange={(next) => (submit.pending || next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">{again ? "Send for review again?" : "Send for review?"}</DialogTitle>
          <DialogDescription>
            {again
              ? "Tell the reviewer what you changed. The review compares the latest saved versions of both branches."
              : "Reviewers and partners on the case can then comment, send it back with a reason, or approve it."}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void submit.mutate(note.trim());
          }}
        >
          {submit.error ? <ProblemNotice error={submit.error} onReload={() => { onClose(); onReload(); }} /> : null}
          <div className="space-y-2">
            <Label htmlFor="submit-note">Note for the reviewer (optional)</Label>
            <Textarea id="submit-note" value={note} onChange={(event) => setNote(event.target.value)} rows={3} maxLength={2000} placeholder="Ready for Maya" className="bg-paper" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={submit.pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={submit.pending}>
              {submit.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {again ? "Send for review again" : "Send for review"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** V5 · send the review back to its requester with a reason. */
export function RequestChangesDialog({ reviewRef, review, open, onClose, onReload, onDone }: Common & { onDone: (review: ReviewRequest) => void }) {
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const send = useMutation(async (text: string) =>
    onDone(await api.reviews.requestChanges(reviewRef, { expected_state_version: review.state_version, reason: text })),
  );
  const { reset } = send;
  useEffect(() => {
    if (!open) return;
    setReason("");
    setTouched(false);
    reset();
  }, [open, reset]);
  const missing = touched && reason.trim() === "";

  return (
    <Dialog open={open} onOpenChange={(next) => (send.pending || next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">Request changes</DialogTitle>
          <DialogDescription>
            The review goes back to {review.requested_by.display_name}, who can update the draft and send it again. Your reason is shown on the review.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            setTouched(true);
            if (reason.trim() !== "") void send.mutate(reason.trim());
          }}
        >
          {send.error ? <ProblemNotice error={send.error} onReload={() => { onClose(); onReload(); }} /> : null}
          <div className="space-y-2">
            <Label htmlFor="changes-reason">What needs to change?</Label>
            <Textarea
              id="changes-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={4}
              aria-invalid={missing}
              placeholder="Fraud carve-out needs a cap."
              className="bg-paper"
            />
            {missing ? <p className="text-xs text-destructive">A reason is required.</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={send.pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={send.pending}>
              {send.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Request changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * V6 · the partner approves exactly what is on screen: these two saved versions, this
 * shared starting version and this combined text. The request echoes all of them, so if
 * anything moved in the meantime the server refuses it as stale instead of approving
 * something the partner did not read.
 */
export function PartnerApprovalDialog({
  reviewRef,
  review,
  open,
  onClose,
  onReload,
  preview,
  versionName,
  sourceName,
  targetName,
  onDone,
}: Common & {
  preview: MergePreview;
  versionName: (revisionId: string) => string;
  sourceName: string;
  targetName: string;
  onDone: (response: CreateApprovalResponse) => void;
}) {
  const [comment, setComment] = useState("");
  const keyFor = useIdempotencyKey();
  const counts = conflictCounts(preview);
  const approve = useMutation(async (text: string) => {
    const body = {
      expected_state_version: review.state_version,
      preview_id: preview.id,
      resolution_version: preview.resolution_version,
      left_revision_id: preview.left_revision_id,
      right_revision_id: preview.right_revision_id,
      base_revision_id: preview.base_revision_id,
      result_hash: preview.result_hash ?? "",
      ...(text ? { comment: text } : {}),
    };
    onDone(await api.reviews.approve(reviewRef, body, { idempotencyKey: keyFor(JSON.stringify(body)) }));
  });
  const { reset } = approve;
  useEffect(() => {
    if (!open) return;
    setComment("");
    reset();
  }, [open, reset]);

  return (
    <Dialog open={open} onOpenChange={(next) => (approve.pending || next ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-2xl">Approve this combined text?</DialogTitle>
          <DialogDescription>
            Your approval covers exactly the versions and the combined text below. If either draft is saved again, or a
            conflict decision changes, the approval lapses and the review returns to you.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void approve.mutate(comment.trim());
          }}
        >
          {approve.error ? <ProblemNotice error={approve.error} onReload={() => { onClose(); onReload(); }} /> : null}
          <Facts
            items={[
              ["Review", review.title],
              ["Branches", <BranchPair key="b" source={sourceName} target={targetName} />],
              ["Source", versionName(preview.right_revision_id)],
              ["Target", versionName(preview.left_revision_id)],
              ["Shared starting point", versionName(preview.base_revision_id)],
              ["Conflicts", counts.total === 0 ? "None" : `${counts.resolved} of ${counts.total} resolved`],
              ["Combined text", preview.result_hash ? <span key="h" className="font-mono text-xs break-all">{preview.result_hash.slice(0, 16)}…</span> : "Not complete"],
            ]}
          />
          <div className="space-y-2">
            <Label htmlFor="approval-comment">Comment (optional)</Label>
            <Textarea
              id="approval-comment"
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              rows={3}
              maxLength={2000}
              placeholder="Approved subject to the notice clause being added later."
              className="bg-paper"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={approve.pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={approve.pending || !preview.is_complete || !preview.result_hash}>
              {approve.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Approve
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** V7 · the partner withdraws an approval; the review returns to "in review". */
export function RevokeApprovalDialog({
  reviewRef,
  review,
  open,
  onClose,
  onReload,
  approval,
  onDone,
}: Common & { approval: Approval; onDone: (response: RevokeApprovalResponse) => void }) {
  const [reason, setReason] = useState("");
  const revoke = useMutation(async (text: string) =>
    onDone(await api.reviews.revokeApproval(reviewRef, approval.id, { expected_state_version: review.state_version, ...(text ? { reason: text } : {}) })),
  );
  const { reset } = revoke;
  useEffect(() => {
    if (!open) return;
    setReason("");
    reset();
  }, [open, reset]);

  return (
    <Dialog open={open} onOpenChange={(next) => (revoke.pending || next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">Withdraw the approval?</DialogTitle>
          <DialogDescription>
            The review goes back to “in review” and cannot be merged until it is approved again. The withdrawn approval
            stays on record.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void revoke.mutate(reason.trim());
          }}
        >
          {revoke.error ? <ProblemNotice error={revoke.error} onReload={() => { onClose(); onReload(); }} /> : null}
          <Facts
            items={[
              ["Approved by", approval.approved_by.display_name],
              ["Approved", formatDateTime(approval.created_at)],
            ]}
          />
          <div className="space-y-2">
            <Label htmlFor="revoke-reason">Reason (optional)</Label>
            <Textarea id="revoke-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={2000} placeholder="Need client confirmation." className="bg-paper" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={revoke.pending}>
              Keep approval
            </Button>
            <Button type="submit" variant="destructive" disabled={revoke.pending}>
              {revoke.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Withdraw approval
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CheckLine({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-2.5 text-sm">
      {ok ? <Check className="mt-0.5 size-4 shrink-0 text-success" aria-label="Met" /> : <X className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="Not met" />}
      <span className={cn(!ok && "text-foreground")}>{children}</span>
    </li>
  );
}

/**
 * V8 · the merge. The server does it in one step or not at all: it re-checks the review's
 * state, both drafts' latest versions, the approval and the combined text, and only then
 * saves the merged version and moves the target branch. This dialog shows what will be
 * sent and never reports a merge the server did not confirm.
 */
export function MergeConfirmationDialog({
  caseId,
  reviewRef,
  review,
  open,
  onClose,
  onReload,
  approval,
  preview,
  target,
  source,
  versionName,
  onDone,
}: Common & {
  caseId: string;
  approval: Approval | null;
  preview: MergePreview | null;
  target: Branch | undefined;
  source: Branch | undefined;
  versionName: (revisionId: string) => string;
  onDone: (response: ExecuteMergeResponse) => void;
}) {
  const keyFor = useIdempotencyKey();
  const counts = conflictCounts(preview);
  const merge = useMutation(async (input: { approvalId: string; target: Branch; source: Branch }) => {
    const body = {
      approval_id: input.approvalId,
      expected_state_version: review.state_version,
      expected_target_head_version: input.target.head_version,
      expected_source_head_version: input.source.head_version,
    };
    onDone(await api.reviews.merge(reviewRef, body, { idempotencyKey: keyFor(JSON.stringify(body)) }));
  });
  const { reset } = merge;
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const approved = review.state === "approved" && approval !== null && approval.status === "active";
  const fresh = approved && !approval.stale;
  const resolved = preview !== null && preview.is_complete;
  const clean = target !== undefined && !target.dirty;
  const ready = approved && fresh && resolved && clean && target !== undefined && source !== undefined;
  const mergedId = hasCode(merge.error, "already_merged") ? merge.error.details["merge_revision_id"] : undefined;
  const reloadAndClose = () => {
    onClose();
    onReload();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (merge.pending || next ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-2xl">Merge these drafts?</DialogTitle>
          <DialogDescription>
            The approved combined text is saved as a new version of the target branch. The source branch is not changed,
            and no earlier version is altered. Either everything below happens or nothing does.
          </DialogDescription>
        </DialogHeader>
        {merge.error ? (
          <ProblemNotice
            error={merge.error}
            onReload={reloadAndClose}
            actions={{
              save_target: target ? (
                <AppLink dest={{ to: "document", caseId, docId: review.document_id, branch: target.id }} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Open the target draft
                </AppLink>
              ) : null,
              open_merge: (
                <>
                  {typeof mergedId === "string" ? (
                    <AppLink dest={{ to: "history", caseId, docId: review.document_id, rev: mergedId }} className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Open the merged version
                    </AppLink>
                  ) : null}
                  <Button type="button" size="sm" variant="outline" onClick={reloadAndClose}>
                    Reload the review
                  </Button>
                </>
              ),
              resolve: (
                <Button type="button" size="sm" variant="outline" onClick={reloadAndClose}>
                  Go to the conflicts
                </Button>
              ),
            }}
          />
        ) : null}
        <Facts
          items={[
            ["Source branch", <span key="s" className="font-mono text-xs break-all">{source?.name ?? "Unknown"}</span>],
            ["Target branch", <span key="t" className="font-mono text-xs break-all">{target?.name ?? "Unknown"}</span>],
            ["Base", preview ? versionName(preview.base_revision_id) : "No preview"],
            ["Latest source", source ? versionName(source.head_revision_id) : "Unknown"],
            ["Latest target", target ? versionName(target.head_revision_id) : "Unknown"],
            ["Conflicts", !preview ? "No preview" : counts.total === 0 ? "None" : `${counts.resolved} of ${counts.total} resolved`],
            ["Review status", stateLabel(review.state)],
            ["Partner approval", approval ? `${approval.approved_by.display_name}, ${formatDateTime(approval.created_at)}` : "None"],
          ]}
        />
        <ul className="space-y-1.5">
          <CheckLine ok={resolved}>{resolved ? "Every conflict is resolved" : "Some conflicts are still unresolved"}</CheckLine>
          <CheckLine ok={approved}>{approved ? "A partner approval is in force" : "There is no partner approval in force"}</CheckLine>
          <CheckLine ok={!approved || fresh}>
            {!approved || fresh ? "The approval matches the current drafts" : "The approval no longer matches the current drafts"}
          </CheckLine>
          <CheckLine ok={clean}>{clean ? "The target draft has no unsaved edits" : "The target draft has unsaved edits; save a version of it first"}</CheckLine>
        </ul>
        {approval && approval.stale ? (
          <div className="rounded-md border border-warning/25 bg-warning-soft px-3.5 py-3 text-sm">
            <p className="font-medium text-warning">This approval cannot be used</p>
            <div className="mt-1 text-foreground/90">
              <StaleReasons approval={approval} />
            </div>
            <p className="mt-1.5 text-foreground/90">Prepare a new preview and have the current text approved again.</p>
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={merge.pending}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={merge.pending || !ready}
            onClick={() => (approval && target && source ? void merge.mutate({ approvalId: approval.id, target, source }) : undefined)}
          >
            {merge.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
            Merge into {target?.name ?? "target"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
