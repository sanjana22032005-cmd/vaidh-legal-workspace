import { GitMerge, Loader2, RotateCcw } from "lucide-react";
import { StatusBadge } from "@/components/data/badges";
import { Button } from "@/components/ui/button";
import type { Branch, VersionTimelineItem } from "@/lib/api";
import { describeError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { kindLabel, lineage, versionName } from "./labels";

/** D3 as a timeline: newest first, each version with who saved it, when, why and where it stands. */
export function VersionTimeline({
  items,
  branches,
  selectedId,
  compareId,
  nameOf,
  onSelect,
  hasMore,
  loadingMore,
  loadMoreError,
  onLoadMore,
}: {
  items: VersionTimelineItem[];
  branches: Branch[];
  selectedId: string | undefined;
  compareId: string | undefined;
  nameOf: (revisionId: string) => string;
  onSelect: (revisionId: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreError: unknown;
  onLoadMore: () => void;
}) {
  const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? null;
  return (
    <>
      <ol className="relative space-y-2 before:absolute before:top-3 before:bottom-3 before:left-[0.6875rem] before:w-px before:bg-border" aria-label="Saved versions">
        {items.map(({ revision, is_head_of }) => {
          const selected = revision.id === selectedId;
          const compared = revision.id === compareId;
          const heads = is_head_of.map(branchName).filter((name): name is string => name !== null);
          return (
            <li key={revision.id} className="relative pl-8">
              <span
                aria-hidden
                className={cn(
                  "absolute top-4 left-1.5 size-3 rounded-full border-2 bg-background",
                  selected ? "border-primary bg-primary" : heads.length > 0 ? "border-brass" : "border-border",
                )}
              />
              <button
                type="button"
                onClick={() => onSelect(revision.id)}
                aria-current={selected ? "true" : undefined}
                className={cn(
                  "block w-full rounded-lg border bg-card px-3.5 py-3 text-left shadow-sheet transition-colors hover:border-foreground/30",
                  selected && "border-primary ring-1 ring-primary",
                )}
              >
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-serif text-base font-semibold">{versionName(revision)}</span>
                  <StatusBadge
                    tone={revision.kind === "merge" ? "primary" : revision.kind === "restore" ? "info" : "neutral"}
                    icon={
                      revision.kind === "merge" ? (
                        <GitMerge aria-hidden />
                      ) : revision.kind === "restore" ? (
                        <RotateCcw aria-hidden />
                      ) : undefined
                    }
                  >
                    {kindLabel(revision.kind)}
                  </StatusBadge>
                  {compared ? <StatusBadge tone="warning">Compared</StatusBadge> : null}
                </span>
                <span className={cn("mt-1.5 block text-sm leading-snug break-words", !revision.change_note && "text-muted-foreground italic")}>
                  {revision.change_note || "No note"}
                </span>
                <span className="mt-1.5 block text-xs text-muted-foreground">
                  {revision.author.display_name} · {formatDateTime(revision.created_at)}
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  On <span className="font-mono">{revision.branch_name}</span> · {lineage(revision, nameOf)}
                </span>
                {heads.length > 0 ? (
                  <span className="mt-2 flex flex-wrap gap-1.5">
                    {heads.map((name) => (
                      <StatusBadge key={name} tone="success">
                        Latest on <span className="font-mono">{name}</span>
                      </StatusBadge>
                    ))}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>
      {loadMoreError ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {describeError(loadMoreError).message}
        </p>
      ) : null}
      {hasMore ? (
        <Button variant="outline" className="mt-3 w-full" onClick={onLoadMore} disabled={loadingMore}>
          {loadingMore ? <Loader2 className="animate-spin" aria-hidden /> : null}
          Show earlier versions
        </Button>
      ) : null}
    </>
  );
}
