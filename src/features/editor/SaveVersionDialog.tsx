import { AlertCircle, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { api, describeError, hasCode, type BranchRef, type SaveVersionResponse } from "@/lib/api";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";

/** B4 · POST {BR}/revisions. Turns the working copy into a version that can never change. */
export function SaveVersionDialog({
  branchRef,
  branchName,
  headVersion,
  open,
  onOpenChange,
  beforeSave,
  onSaved,
  onOutdated,
}: {
  branchRef: BranchRef;
  branchName: string;
  headVersion: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Sends anything still unsent. False when it could not all be sent. */
  beforeSave: () => Promise<boolean>;
  onSaved: (result: SaveVersionResponse) => void;
  /** Someone else saved a version first. */
  onOutdated: () => void;
}) {
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState(false);
  const [unsent, setUnsent] = useState(false);
  const keyFor = useIdempotencyKey();

  const save = useMutation(async (changeNote: string) => {
    setUnsent(false);
    if (!(await beforeSave())) {
      setUnsent(true);
      return;
    }
    const body = { change_note: changeNote, expected_head_version: headVersion };
    onSaved(
      await api.branches.saveVersion(branchRef, body, {
        idempotencyKey: keyFor(JSON.stringify([branchRef.branchId, body])),
      }),
    );
  });
  const { reset } = save;

  useEffect(() => {
    if (open) {
      setNote("");
      setTouched(false);
      setUnsent(false);
      reset();
    }
  }, [open, reset]);

  const outdated = hasCode(save.error, "head_version_mismatch");
  useEffect(() => {
    if (outdated) onOutdated();
  }, [outdated, onOutdated]);

  const missing = touched && note.trim() === "";
  const problem = unsent
    ? "Some of your changes have not reached the server yet. Check your connection and try again."
    : outdated
      ? "Someone saved a version of this branch a moment ago. The draft has been refreshed; check it and save again."
      : save.error
        ? describeError(save.error).message
        : null;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (note.trim() === "") return;
    void save.mutate(note.trim());
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (save.pending ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">Save a version</DialogTitle>
          <DialogDescription>
            A version is a permanent record of the draft on <span className="font-mono text-xs">{branchName}</span> as
            it stands now, including other people's changes. It cannot be edited afterwards.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="space-y-5">
          {problem ? (
            <div
              role="alert"
              className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>{problem}</p>
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="version-note">What changed</Label>
            <Textarea
              id="version-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={500}
              aria-invalid={missing}
              aria-describedby="version-note-help"
              placeholder="Liability cap to INR 4,000,000"
            />
            <p id="version-note-help" className={missing ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {missing ? "Describe the change, so others can find this version later." : "Shown in the version history."}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.pending}>
              {save.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Save version
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
