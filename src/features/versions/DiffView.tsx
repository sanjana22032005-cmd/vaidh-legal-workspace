import { ArrowLeftRight, X } from "lucide-react";
import { StatusBadge } from "@/components/data/badges";
import { EmptyState, ErrorState } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, type Block, type DiffChange } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { blockText } from "@/lib/sync/blocks";
import { cn } from "@/lib/utils";
import { versionName } from "./labels";

const CHANGE_LABEL: Record<string, string> = {
  added: "Added",
  deleted: "Removed",
  modified: "Changed",
  moved: "Moved",
};
const CHANGE_TONE = { added: "success", deleted: "danger", modified: "warning", moved: "info" } as const;

const text = (block: Block | null) => (block ? blockText(block) : "");

function Change({ change }: { change: DiffChange }) {
  const tone = CHANGE_TONE[change.change as keyof typeof CHANGE_TONE] ?? "neutral";
  return (
    <li className="rounded-lg border bg-paper p-4 shadow-sheet">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={tone}>{CHANGE_LABEL[change.change] ?? change.change}</StatusBadge>
        {change.moved ? (
          <span className="text-xs text-muted-foreground">
            {change.change === "moved" ? "From" : "Also moved from"} position {change.moved.from_index + 1} to position{" "}
            {change.moved.to_index + 1}
          </span>
        ) : null}
        {change.clause_heading ? <span className="eyebrow ml-auto text-right">{change.clause_heading}</span> : null}
      </div>
      <p className="doc-text mt-3 break-words">
        {change.change === "modified" && change.word_diff ? (
          change.word_diff.map((part, index) =>
            part.op === "equal" ? (
              <span key={index}>{part.text}</span>
            ) : part.op === "delete" ? (
              <del key={index} className="rounded-sm bg-destructive-soft text-destructive decoration-1">
                {part.text}
              </del>
            ) : (
              <ins key={index} className="rounded-sm bg-success-soft text-success decoration-1 underline-offset-4">
                {part.text}
              </ins>
            ),
          )
        ) : change.change === "deleted" ? (
          <del className="text-muted-foreground decoration-1">{text(change.before) || "(empty paragraph)"}</del>
        ) : (
          <span className={cn(change.change === "added" && "rounded-sm bg-success-soft")}>
            {text(change.after ?? change.before) || "(empty paragraph)"}
          </span>
        )}
      </p>
    </li>
  );
}

/** X1 · what changed between two saved versions: paragraph by paragraph, word by word. */
export function DiffView({
  caseId,
  docId,
  fromId,
  toId,
  onSwap,
  onClose,
}: {
  caseId: string;
  docId: string;
  fromId: string;
  toId: string;
  onSwap: () => void;
  onClose: () => void;
}) {
  const diff = useAsync(
    (signal) => api.documents.diff(caseId, docId, { from: fromId, to: toId }, { signal }),
    [caseId, docId, fromId, toId],
  );

  const controls = (
    <div className="flex shrink-0 gap-2">
      <Button size="sm" variant="outline" onClick={onSwap}>
        <ArrowLeftRight aria-hidden /> Swap
      </Button>
      <Button size="sm" variant="ghost" onClick={onClose}>
        <X aria-hidden /> Close comparison
      </Button>
    </div>
  );

  if (diff.status === "loading") {
    return (
      <div role="status" aria-label="Comparing versions" className="space-y-3">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }
  if (diff.status === "error") {
    return (
      <div className="space-y-3">
        <div className="flex justify-end">{controls}</div>
        <ErrorState error={diff.error} onRetry={diff.refetch} title="These versions could not be compared" />
      </div>
    );
  }

  const { summary, changes, from, to } = diff.data;
  const counts: [number, string][] = [
    [summary.modified, "changed"],
    [summary.added, "added"],
    [summary.deleted, "removed"],
    [summary.moved, "moved"],
    [summary.unchanged, "unchanged"],
  ];
  return (
    <section aria-label="Comparison">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="font-serif text-lg font-semibold">
            From {versionName(from)} to {versionName(to)}
          </h4>
          <p className="mt-1 text-sm text-muted-foreground">
            {counts.map(([count, label], index) => (
              <span key={label}>
                {index > 0 ? " · " : ""}
                <span className={cn(count > 0 && label !== "unchanged" && "font-medium text-foreground")}>
                  {count} {label}
                </span>
              </span>
            ))}
            <span className="sr-only"> paragraphs</span>
          </p>
        </div>
        {controls}
      </div>
      {changes.length === 0 ? (
        <EmptyState title="No differences" className="mt-4">
          These two versions have the same text.
        </EmptyState>
      ) : (
        <ol className="mt-4 space-y-3">
          {changes.map((change) => (
            <Change key={`${change.block_id}:${change.change}`} change={change} />
          ))}
        </ol>
      )}
    </section>
  );
}
