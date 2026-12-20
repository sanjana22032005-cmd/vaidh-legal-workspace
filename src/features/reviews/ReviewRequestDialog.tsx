import { Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { AppLink } from "@/components/nav/AppLink";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, hasCode, type ReviewRequest } from "@/lib/api";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";
import { ProblemNotice } from "./parts";
import type { DraftWithBranches } from "./useCaseReviews";

const MAX_TITLE = 300;
const MAX_DESCRIPTION = 4000;

/**
 * V1 · POST {DOC}/reviews. A review asks for the changes on one branch of a draft (the
 * source) to be brought into another (the target). It starts as a draft; nothing is merged
 * until a partner approves the exact text.
 */
export function ReviewRequestDialog({
  caseId,
  open,
  onOpenChange,
  drafts,
  defaultDocId,
  defaultSourceId,
  onCreated,
}: {
  caseId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  drafts: DraftWithBranches[];
  defaultDocId?: string | undefined;
  defaultSourceId?: string | undefined;
  onCreated: (review: ReviewRequest) => void;
}) {
  const [docId, setDocId] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [touched, setTouched] = useState(false);
  const keyFor = useIdempotencyKey();

  const create = useMutation(async (input: { docId: string; body: Parameters<typeof api.reviews.create>[2] }) => {
    onCreated(await api.reviews.create(caseId, input.docId, input.body, { idempotencyKey: keyFor(JSON.stringify(input)) }));
  });
  const { reset } = create;

  const draft = drafts.find((item) => item.document.id === docId);
  const branches = draft?.branches ?? [];

  function chooseDraft(nextDocId: string, preferredSource?: string) {
    const next = drafts.find((item) => item.document.id === nextDocId);
    const list = next?.branches ?? [];
    const target = list.find((branch) => branch.is_default) ?? list[0];
    const source = list.find((branch) => branch.id === preferredSource) ?? list.find((branch) => branch.id !== target?.id);
    setDocId(nextDocId);
    setSourceId(source?.id ?? "");
    setTargetId(source && target && source.id === target.id ? (list.find((branch) => branch.id !== source.id)?.id ?? "") : (target?.id ?? ""));
  }

  useEffect(() => {
    if (!open) return;
    chooseDraft(drafts.find((item) => item.document.id === defaultDocId)?.document.id ?? drafts[0]?.document.id ?? "", defaultSourceId);
    setTitle("");
    setDescription("");
    setTouched(false);
    reset();
    // Only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const trimmed = title.trim();
  const same = sourceId !== "" && sourceId === targetId;
  const titleError = touched && trimmed === "" ? "Give the review a title." : null;
  const branchError = same ? "Choose two different branches." : touched && (sourceId === "" || targetId === "") ? "Choose both branches." : null;
  const existingId = hasCode(create.error, "review_already_open") ? create.error.details["review_id"] : undefined;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (trimmed === "" || docId === "" || sourceId === "" || targetId === "" || same) return;
    void create.mutate({ docId, body: { title: trimmed, description: description.trim(), target_branch_id: targetId, source_branch_id: sourceId } });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (create.pending ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-2xl">New review request</DialogTitle>
          <DialogDescription>
            Ask for the saved changes on one branch to be reviewed and brought into another. It starts as a draft that
            you send for review when ready. Only saved versions are compared; unsaved edits are not included.
          </DialogDescription>
        </DialogHeader>
        {drafts.length === 0 ? (
          <p className="rounded-md border bg-secondary/50 px-3.5 py-3 text-sm text-muted-foreground">
            This case has no drafts yet. Create one in the workspace first.
          </p>
        ) : (
          <form onSubmit={onSubmit} noValidate className="space-y-5">
            {create.error ? (
              <ProblemNotice
                error={create.error}
                actions={{
                  open_existing:
                    typeof existingId === "string" ? (
                      <AppLink dest={{ to: "review", caseId, docId, reviewId: existingId }} className={buttonVariants({ variant: "outline", size: "sm" })}>
                        Open the existing review
                      </AppLink>
                    ) : null,
                }}
              />
            ) : null}
            <div className="space-y-2">
              <Label htmlFor="review-doc">Draft</Label>
              <Select value={docId} onValueChange={(next) => chooseDraft(next)}>
                <SelectTrigger id="review-doc" className="w-full bg-paper">
                  <SelectValue placeholder="Choose a draft" />
                </SelectTrigger>
                <SelectContent>
                  {drafts.map((item) => (
                    <SelectItem key={item.document.id} value={item.document.id}>
                      {item.document.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {branches.length < 2 ? (
              <p className="rounded-md border bg-secondary/50 px-3.5 py-3 text-sm text-muted-foreground">
                This draft has only one branch. A review compares two; create a branch in the draft first.
              </p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="review-source">Changes from (source)</Label>
                  <Select value={sourceId} onValueChange={setSourceId}>
                    <SelectTrigger id="review-source" className="w-full bg-paper font-mono text-xs" aria-invalid={branchError !== null}>
                      <SelectValue placeholder="Choose a branch" />
                    </SelectTrigger>
                    <SelectContent>
                      {branches.map((branch) => (
                        <SelectItem key={branch.id} value={branch.id} className="font-mono text-xs">
                          {branch.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="review-target">Into (target)</Label>
                  <Select value={targetId} onValueChange={setTargetId}>
                    <SelectTrigger id="review-target" className="w-full bg-paper font-mono text-xs" aria-invalid={branchError !== null}>
                      <SelectValue placeholder="Choose a branch" />
                    </SelectTrigger>
                    <SelectContent>
                      {branches.map((branch) => (
                        <SelectItem key={branch.id} value={branch.id} className="font-mono text-xs">
                          {branch.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {branchError ? <p className="text-xs text-destructive sm:col-span-2">{branchError}</p> : null}
                {branches.find((branch) => branch.id === sourceId)?.dirty ? (
                  <p className="text-xs leading-relaxed text-warning sm:col-span-2">
                    The source branch has edits that are not in a saved version. They are not part of the review until a version is saved.
                  </p>
                ) : null}
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="review-title">Title</Label>
              <Input
                id="review-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={MAX_TITLE}
                aria-invalid={titleError !== null}
                placeholder="Liability cap and wording"
                className="bg-paper"
              />
              {titleError ? <p className="text-xs text-destructive">{titleError}</p> : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="review-description">What should the reviewer know? (optional)</Label>
              <Textarea id="review-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={MAX_DESCRIPTION} rows={3} className="bg-paper" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={create.pending}>
                Cancel
              </Button>
              <Button type="submit" disabled={create.pending || branches.length < 2}>
                {create.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
                Create review request
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
