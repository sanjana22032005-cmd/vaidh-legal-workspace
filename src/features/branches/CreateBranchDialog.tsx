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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, describeError, hasCode, type Branch } from "@/lib/api";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";

const MAX_NAME = 120;

export interface BranchStart {
  revisionId: string;
  label: string;
}

/** B2 · POST {DOC}/branches. A branch always starts from a saved version; no version is created. */
export function CreateBranchDialog({
  caseId,
  docId,
  open,
  onOpenChange,
  starts,
  defaultStart,
  note,
  onCreated,
}: {
  caseId: string;
  docId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The saved versions the branch can start from. */
  starts: BranchStart[];
  defaultStart: string | undefined;
  /** Shown under the starting point, e.g. that unsaved changes are not carried over. */
  note?: string | undefined;
  onCreated: (branch: Branch) => void;
}) {
  const [name, setName] = useState("");
  const [from, setFrom] = useState("");
  const [touched, setTouched] = useState(false);
  const keyFor = useIdempotencyKey();

  const create = useMutation(async (body: { name: string; from_revision_id: string }) => {
    onCreated(
      await api.branches.create(caseId, docId, body, { idempotencyKey: keyFor(JSON.stringify([docId, body])) }),
    );
  });
  const { reset } = create;

  useEffect(() => {
    if (!open) return;
    setName("");
    setTouched(false);
    setFrom(defaultStart && starts.some((s) => s.revisionId === defaultStart) ? defaultStart : (starts[0]?.revisionId ?? ""));
    reset();
    // Only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const trimmed = name.trim();
  const taken = hasCode(create.error, "name_conflict");
  const nameError =
    touched && trimmed === ""
      ? "Give the branch a name."
      : taken
        ? "A branch with this name already exists in this draft. Choose another name."
        : null;
  const otherError = create.error && !taken ? describeError(create.error).message : null;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (trimmed === "" || from === "") return;
    void create.mutate({ name: trimmed, from_revision_id: from });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (create.pending ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl">New branch</DialogTitle>
          <DialogDescription>
            A branch is a separate line of the draft. Work on it does not change the branch it started from until a
            partner approves a merge.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="space-y-5">
          {otherError ? (
            <div role="alert" className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>{otherError}</p>
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="branch-name">Branch name</Label>
            <Input
              id="branch-name"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (create.error) reset();
              }}
              maxLength={MAX_NAME}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={nameError !== null}
              aria-describedby="branch-name-help"
              placeholder="arjun-liability-cap"
              className="font-mono text-sm"
            />
            <p id="branch-name-help" className={nameError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {nameError ?? "Names are unique within a draft."}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="branch-from">Start from</Label>
            {starts.length > 1 ? (
              <Select value={from} onValueChange={setFrom}>
                <SelectTrigger id="branch-from" className="w-full bg-paper">
                  <SelectValue placeholder="Choose a saved version" />
                </SelectTrigger>
                <SelectContent>
                  {starts.map((start) => (
                    <SelectItem key={start.revisionId} value={start.revisionId}>
                      {start.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p id="branch-from" className="rounded-md border bg-secondary/50 px-3 py-2 text-sm">
                {starts[0]?.label ?? "No saved version"}
              </p>
            )}
            <p className="text-xs leading-relaxed text-muted-foreground">
              {note ?? "The new branch begins with the text of this saved version."}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={create.pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.pending || from === ""}>
              {create.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Create branch
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
