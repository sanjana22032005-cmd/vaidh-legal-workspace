import { ChevronLeft, ChevronRight, CircleCheck, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { StatusBadge } from "@/components/data/badges";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { api, type Block, type MergeConflict, type MergePreview, type ResolutionChoice, type ReviewRef, type UpdateResolutionsResponse } from "@/lib/api";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";
import { blockText } from "@/lib/sync/blocks";
import { wordDiff } from "@/lib/textDiff";
import { cn } from "@/lib/utils";
import { CHOICE_LABEL, conflictLabel, customBlock } from "./model";
import { ProblemNotice } from "./parts";

/** One wording of the paragraph, with what differs from the starting text marked. */
function Wording({ title, subtitle, block, base, emptyText }: { title: string; subtitle: string; block: Block | null; base: Block | null; emptyText: string }) {
  const text = block ? blockText(block) : "";
  return (
    <div className="min-w-0 rounded-md border bg-paper p-3.5">
      <p className="eyebrow">{title}</p>
      <p className="truncate font-mono text-xs text-muted-foreground">{subtitle}</p>
      {block ? (
        <p className="doc-text mt-2 break-words">
          {base && base !== block
            ? wordDiff(blockText(base), text).map((part, index) =>
                part.op === "equal" ? (
                  <span key={index}>{part.text}</span>
                ) : part.op === "insert" ? (
                  <ins key={index} className="rounded-sm bg-warning-soft text-warning decoration-1 underline-offset-4">
                    {part.text}
                  </ins>
                ) : null,
              )
            : text || "(empty paragraph)"}
        </p>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground italic">{emptyText}</p>
      )}
    </div>
  );
}

/**
 * X4 · one conflict: the starting text and both drafts' versions of it, and the decision.
 * The choices are exactly the backend's: keep the target's wording, keep the source's,
 * write new wording, or remove the paragraph. Every decision needs a reason. Saving sends
 * the version of the resolutions this screen was looking at, so two people deciding at
 * once cannot silently overwrite each other.
 */
export function ConflictResolutionPanel({
  reviewRef,
  preview,
  conflict,
  position,
  total,
  onPrevious,
  onNext,
  targetName,
  sourceName,
  location,
  canResolve,
  lockedReason,
  nameOf,
  onSaved,
  onReload,
  onNewPreview,
}: {
  reviewRef: ReviewRef;
  preview: MergePreview;
  conflict: MergeConflict;
  /** 1-based position among all conflicts. */
  position: number;
  total: number;
  onPrevious: () => void;
  onNext: () => void;
  targetName: string;
  sourceName: string;
  /** Where the paragraph sits, in words. */
  location: string;
  canResolve: boolean;
  /** Why it cannot be resolved here, when it cannot. */
  lockedReason: string | null;
  nameOf: (userId: string) => string;
  onSaved: (response: UpdateResolutionsResponse) => void;
  onReload: () => void;
  onNewPreview: (() => void) | undefined;
}) {
  const stored = preview.resolutions[conflict.conflict_id] ?? null;
  const [choice, setChoice] = useState<ResolutionChoice | "">("");
  const [custom, setCustom] = useState("");
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const keyFor = useIdempotencyKey();

  const save = useMutation(async (body: Parameters<typeof api.reviews.resolve>[2]) => {
    onSaved(await api.reviews.resolve(reviewRef, preview.id, body, { idempotencyKey: keyFor(JSON.stringify([preview.id, body])) }));
  });
  const { reset } = save;

  useEffect(() => {
    setChoice(stored?.choice ?? "");
    setCustom(stored?.choice === "custom" && stored.chosen_block ? blockText(stored.chosen_block) : blockText(conflict.right ?? conflict.left ?? conflict.base ?? { runs: [] }));
    setReason(stored?.reason ?? "");
    setTouched(false);
    reset();
    // When another conflict is opened, or its stored resolution changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conflict.conflict_id, preview.resolution_version]);

  const moveOnly = conflict.type === "move_move";
  const options: { value: ResolutionChoice; label: string; hint: string }[] = [
    {
      value: "take_left",
      label: moveOnly ? "Keep the target draft's position" : conflict.left ? "Keep the target draft's wording" : "Keep it deleted, as in the target draft",
      hint: targetName,
    },
    {
      value: "take_right",
      label: moveOnly ? "Keep the source draft's position" : conflict.right ? "Keep the source draft's wording" : "Delete it, as in the source draft",
      hint: sourceName,
    },
    { value: "custom", label: "Write the wording", hint: "For example, to keep parts of both" },
    { value: "delete", label: "Remove the paragraph", hint: "It will not be in the merged text" },
  ];

  const customError = touched && choice === "custom" && custom.trim() === "" ? "Write the wording to use." : null;
  const reasonError = touched && reason.trim() === "" ? "Give a reason for this decision." : null;
  const choiceError = touched && choice === "" ? "Choose how to resolve this conflict." : null;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (choice === "" || reason.trim() === "" || (choice === "custom" && custom.trim() === "")) return;
    const chosen = choice === "custom" ? customBlock(conflict, custom.trim()) : null;
    if (choice === "custom" && !chosen) return;
    void save.mutate({
      expected_resolution_version: preview.resolution_version,
      resolutions: [{ conflict_id: conflict.conflict_id, choice, reason: reason.trim(), ...(chosen ? { chosen_block: chosen } : {}) }],
    });
  }

  const both = [conflict.left, conflict.right].flatMap((block) => (block ? [blockText(block)] : []));

  return (
    <section aria-label={`Conflict ${position} of ${total}`} className="rounded-lg border bg-paper p-4 shadow-sheet sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-serif text-lg font-semibold">
              Conflict {position} of {total}
            </h4>
            {stored ? (
              <StatusBadge tone="success" icon={<CircleCheck aria-hidden />}>
                Resolved
              </StatusBadge>
            ) : (
              <StatusBadge tone="warning">Unresolved</StatusBadge>
            )}
          </div>
          <p className="mt-1 text-sm">{conflictLabel(conflict.type)}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{location}</p>
        </div>
        {total > 1 ? (
          <div className="flex shrink-0 gap-1.5" role="group" aria-label="Move between conflicts">
            <Button size="sm" variant="outline" onClick={onPrevious}>
              <ChevronLeft aria-hidden /> Previous
            </Button>
            <Button size="sm" variant="outline" onClick={onNext}>
              Next <ChevronRight aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-3">
        <Wording title="Starting text" subtitle="Before either draft changed it" block={conflict.base} base={null} emptyText="Not in the starting version: both drafts added it" />
        <Wording title="Target draft" subtitle={targetName} block={conflict.left} base={conflict.base} emptyText="Deleted in the target draft" />
        <Wording title="Source draft" subtitle={sourceName} block={conflict.right} base={conflict.base} emptyText="Deleted in the source draft" />
      </div>
      {moveOnly ? (
        <p className="mt-2 text-xs text-muted-foreground">The wording is the same in both drafts; only where the paragraph sits differs.</p>
      ) : null}

      {stored ? (
        <div className="mt-4 rounded-md border border-success/25 bg-success-soft px-3.5 py-3 text-sm">
          <p className="font-medium text-success">{CHOICE_LABEL[stored.choice] ?? stored.choice}</p>
          {stored.chosen_block && stored.choice !== "delete" ? <p className="doc-text mt-1.5 break-words">{blockText(stored.chosen_block)}</p> : null}
          <p className="mt-1.5 text-foreground/90">Reason: {stored.reason}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Decided by {nameOf(stored.resolved_by)}
            {stored.retained_comment_ids.length > 0
              ? ` · ${stored.retained_comment_ids.length} open ${stored.retained_comment_ids.length === 1 ? "comment" : "comments"} on this paragraph kept with the decision`
              : ""}
          </p>
        </div>
      ) : null}

      {canResolve ? (
        <form onSubmit={onSubmit} noValidate className="mt-5 space-y-4 border-t pt-5">
          {save.error ? <ProblemNotice error={save.error} onReload={onReload} onNewPreview={onNewPreview} /> : null}
          <fieldset className="space-y-2.5">
            <legend className="text-sm font-medium">{stored ? "Change the decision" : "Decide"}</legend>
            <RadioGroup value={choice} onValueChange={(next) => setChoice(next as ResolutionChoice)} className="grid gap-2 sm:grid-cols-2" aria-invalid={choiceError !== null}>
              {options.map((option) => (
                <label
                  key={option.value}
                  htmlFor={`choice-${option.value}`}
                  className={cn(
                    "flex cursor-pointer gap-2.5 rounded-md border px-3 py-2.5 text-sm transition-colors hover:bg-secondary/50",
                    choice === option.value && "border-primary/50 bg-accent/40",
                  )}
                >
                  <RadioGroupItem id={`choice-${option.value}`} value={option.value} className="mt-0.5" />
                  <span className="min-w-0">
                    <span className="block font-medium">{option.label}</span>
                    <span className="block truncate text-xs text-muted-foreground">{option.hint}</span>
                  </span>
                </label>
              ))}
            </RadioGroup>
            {choiceError ? <p className="text-xs text-destructive">{choiceError}</p> : null}
          </fieldset>

          {choice === "custom" ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="conflict-custom">Wording to use</Label>
                {both.length === 2 ? (
                  <Button type="button" size="sm" variant="ghost" onClick={() => setCustom(both.join(" "))}>
                    Start from both wordings
                  </Button>
                ) : null}
              </div>
              <Textarea id="conflict-custom" value={custom} onChange={(event) => setCustom(event.target.value)} rows={4} aria-invalid={customError !== null} className="doc-text bg-paper" />
              <p className={customError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                {customError ?? "Saved as plain text in this paragraph; bold and italics can be added in the draft after the merge."}
              </p>
            </div>
          ) : null}

          <div className="space-y-2">
            <Label htmlFor="conflict-reason">Reason</Label>
            <Textarea
              id="conflict-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={2}
              maxLength={2000}
              aria-invalid={reasonError !== null}
              placeholder="Client change request of 19 June sets INR 4,000,000; fraud carve-out kept as drafted."
              className="bg-paper"
            />
            <p className={reasonError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {reasonError ?? "Kept with the decision. Saving a decision sets aside any approval already given, because the combined text changes."}
            </p>
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={save.pending}>
              {save.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {stored ? "Save new decision" : "Save decision"}
            </Button>
          </div>
        </form>
      ) : lockedReason ? (
        <p className="mt-4 border-t pt-4 text-sm text-muted-foreground">{lockedReason}</p>
      ) : null}
    </section>
  );
}
