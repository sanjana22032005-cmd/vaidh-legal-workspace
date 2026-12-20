import { AlertCircle, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, describeError, hasCode, type Branch, type RestoreRevisionResponse, type RevisionSummary } from "@/lib/api";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";
import { versionName } from "./labels";

/**
 * RS1 · POST {BR}/restore. Restoring never edits history: it adds a new version to the
 * chosen branch with the text of the earlier one. The dialog is the confirmation.
 */
export function RestoreDialog({
  caseId,
  docId,
  revision,
  branches,
  defaultBranchId,
  onClose,
  onRestored,
  onOutdated,
}: {
  caseId: string;
  docId: string;
  /** The version to bring back; null closes the dialog. */
  revision: RevisionSummary | null;
  branches: Branch[];
  defaultBranchId: string | undefined;
  onClose: () => void;
  onRestored: (result: RestoreRevisionResponse) => void;
  /** The branch moved on since the list was loaded. */
  onOutdated: () => void;
}) {
  const [branchId, setBranchId] = useState("");
  const [note, setNote] = useState("");
  const keyFor = useIdempotencyKey();
  const open = revision !== null;

  const restore = useMutation(async (input: { branch: Branch; revision: RevisionSummary; note: string }) => {
    const body = {
      source_revision_id: input.revision.id,
      expected_head_version: input.branch.head_version,
      change_note: input.note,
    };
    onRestored(
      await api.branches.restore(
        { caseId, documentId: docId, branchId: input.branch.id },
        body,
        { idempotencyKey: keyFor(JSON.stringify([input.branch.id, body])) },
      ),
    );
  });
  const { reset } = restore;

  const revisionId = revision?.id;
  useEffect(() => {
    if (!revision) return;
    const preferred =
      branches.find((b) => b.id === defaultBranchId) ??
      branches.find((b) => b.name === revision.branch_name) ??
      branches.find((b) => b.is_default) ??
      branches[0];
    setBranchId(preferred?.id ?? "");
    setNote(`Restore ${versionName(revision).toLowerCase()}`);
    reset();
    // Only when the dialog opens for a version.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revisionId]);

  const outdated = hasCode(restore.error, "head_version_mismatch");
  useEffect(() => {
    if (outdated) onOutdated();
  }, [outdated, onOutdated]);

  const branch = branches.find((b) => b.id === branchId);
  const isHead = branch && revision ? branch.head_revision_id === revision.id : false;
  const dirty = branch?.dirty === true || hasCode(restore.error, "working_copy_dirty");
  const blocker = !branch
    ? null
    : isHead
      ? "This is already the latest version of this branch."
      : dirty
        ? "This branch has changes that are not in a saved version. Save a version of it first, so nothing is lost, then restore."
        : null;
  const problem = outdated
    ? "Someone saved a version of this branch a moment ago. The list has been refreshed; check it and restore again."
    : hasCode(restore.error, "already_current")
      ? "The branch already has exactly this text, so there is nothing to restore."
      : restore.error && !hasCode(restore.error, "working_copy_dirty")
        ? describeError(restore.error).message
        : null;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!branch || !revision || blocker) return;
    void restore.mutate({ branch, revision, note: note.trim() });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !restore.pending ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">Restore {revision ? versionName(revision).toLowerCase() : "version"}</DialogTitle>
          <DialogDescription>
            This adds a new version to the branch with the text of {revision ? versionName(revision).toLowerCase() : "this version"}.
            Nothing is deleted: every existing version stays in the history exactly as it is.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="space-y-5">
          {problem ? (
            <div role="alert" className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>{problem}</p>
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="restore-branch">Restore onto branch</Label>
            <Select
              value={branchId}
              onValueChange={(next) => {
                setBranchId(next);
                reset();
              }}
            >
              <SelectTrigger id="restore-branch" className="w-full bg-paper font-mono text-xs">
                <SelectValue placeholder="Choose a branch" />
              </SelectTrigger>
              <SelectContent>
                {branches.map((item) => (
                  <SelectItem key={item.id} value={item.id} className="font-mono text-xs">
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {blocker ? (
              <p role="status" className="rounded-md border border-warning/25 bg-warning-soft px-3 py-2 text-xs leading-relaxed text-warning">
                {blocker}{" "}
                {dirty && !isHead && branch ? (
                  <AppLink
                    dest={{ to: "document", caseId, docId, branch: branch.id }}
                    className="font-medium underline underline-offset-4"
                  >
                    Open the branch
                  </AppLink>
                ) : null}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">The branch's draft will show the restored text.</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="restore-note">Note for the history</Label>
            <Textarea
              id="restore-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={2}
              maxLength={500}
              placeholder="Restore the version before the fraud carve-out"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={restore.pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={restore.pending || !branch || blocker !== null}>
              {restore.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Restore {revision ? versionName(revision).toLowerCase() : ""}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
