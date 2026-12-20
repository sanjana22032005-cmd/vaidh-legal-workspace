import { AlertCircle, Loader2 } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, describeError, hasCode, type EvidenceEntry } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useMutation } from "@/lib/hooks/useMutation";
import { KindBadge, QualifierBadge } from "./badges";
import { fieldLabel, formatValue } from "./model";

function Summary({ entry, source, children }: { entry: EvidenceEntry; source: string; children?: ReactNode }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-md border bg-secondary/40 p-3.5 text-sm">
      <dt className="text-muted-foreground">Field</dt>
      <dd>{fieldLabel(entry.field_key)}</dd>
      <dt className="text-muted-foreground">Value</dt>
      <dd className="font-serif text-base break-words">{formatValue(entry.value)}</dd>
      <dt className="text-muted-foreground">Kind</dt>
      <dd className="flex flex-wrap items-center gap-2">
        <KindBadge entry={entry} />
        {entry.qualifier ? <QualifierBadge qualifier={entry.qualifier} /> : null}
      </dd>
      <dt className="text-muted-foreground">From</dt>
      <dd className="break-words">{source}</dd>
      {children}
    </dl>
  );
}

function Problem({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive">
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>{children}</p>
    </div>
  );
}

interface Props {
  caseId: string;
  /** The entry to act on; null closes the dialog. */
  entry: EvidenceEntry | null;
  source: string;
  onClose: () => void;
  onDone: (entry: EvidenceEntry) => void;
  /** The entry is not in the state this dialog assumed; the table should be reloaded. */
  onStale: () => void;
}

/** E4 · approve one specific entry. Partners only; the server decides. */
export function EvidenceApprovalDialog({ caseId, entry, source, onClose, onDone, onStale }: Props) {
  const approve = useMutation(async (entryId: string) => onDone(await api.evidence.approve(caseId, entryId)));
  const { reset } = approve;
  const entryId = entry?.id;
  useEffect(() => reset(), [entryId, reset]);

  const stale = hasCode(approve.error, "state_transition_invalid", "not_found");
  const close = () => {
    onClose();
    if (stale) onStale();
  };

  return (
    <Dialog open={entry !== null} onOpenChange={(next) => (approve.pending || next ? undefined : close())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">Approve this value?</DialogTitle>
          <DialogDescription>
            Your approval is recorded with your name and the time, for this entry only. Other entries with the same
            value are not approved by it.
          </DialogDescription>
        </DialogHeader>
        {approve.error ? (
          <Problem>
            {hasCode(approve.error, "state_transition_invalid")
              ? "This entry has already been approved once. An entry whose approval was withdrawn cannot be approved again; add a correction with the value and approve that instead."
              : hasCode(approve.error, "permission_denied")
                ? "Only a partner on this case can approve evidence."
                : hasCode(approve.error, "not_found")
                  ? "This entry is no longer there."
                  : describeError(approve.error).message}
          </Problem>
        ) : null}
        {entry ? <Summary entry={entry} source={source} /> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close} disabled={approve.pending}>
            {stale ? "Close" : "Cancel"}
          </Button>
          <Button type="button" disabled={approve.pending || stale || !entry} onClick={() => entry && void approve.mutate(entry.id)}>
            {approve.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
            Approve value
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** E5 · withdraw the approval of one entry. The entry and its value stay; the withdrawal is recorded. */
export function EvidenceRevocationDialog({ caseId, entry, source, onClose, onDone, onStale }: Props) {
  const revoke = useMutation(async (entryId: string) => onDone(await api.evidence.revokeApproval(caseId, entryId)));
  const { reset } = revoke;
  const entryId = entry?.id;
  useEffect(() => reset(), [entryId, reset]);

  const stale = hasCode(revoke.error, "state_transition_invalid", "not_found");
  const close = () => {
    onClose();
    if (stale) onStale();
  };

  return (
    <Dialog open={entry !== null} onOpenChange={(next) => (revoke.pending || next ? undefined : close())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">Withdraw this approval?</DialogTitle>
          <DialogDescription>
            The value stays on record but is no longer shown as approved. The withdrawal is recorded with your name.
            This entry cannot be approved again afterwards.
          </DialogDescription>
        </DialogHeader>
        {revoke.error ? (
          <Problem>
            {hasCode(revoke.error, "state_transition_invalid")
              ? "This entry no longer has an approval to withdraw."
              : hasCode(revoke.error, "permission_denied")
                ? "Only a partner on this case can withdraw an approval."
                : hasCode(revoke.error, "not_found")
                  ? "This entry is no longer there."
                  : describeError(revoke.error).message}
          </Problem>
        ) : null}
        {entry ? (
          <Summary entry={entry} source={source}>
            {entry.approval ? (
              <>
                <dt className="text-muted-foreground">Approved</dt>
                <dd>
                  {entry.approval.approved_by.display_name}, {formatDateTime(entry.approval.approved_at)}
                </dd>
              </>
            ) : null}
          </Summary>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close} disabled={revoke.pending}>
            {stale ? "Close" : "Keep approval"}
          </Button>
          <Button type="button" variant="destructive" disabled={revoke.pending || stale || !entry} onClick={() => entry && void revoke.mutate(entry.id)}>
            {revoke.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
            Withdraw approval
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
