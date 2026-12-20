import { ChevronDown, ChevronUp, Eye, EyeOff } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { StatusBadge } from "@/components/data/badges";
import { EmptyState, ErrorState } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, type Block, type DiffChange, type Revision, type WordDiffOp } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks/useAsync";
import { blockText } from "@/lib/sync/blocks";
import { cn } from "@/lib/utils";

type RowKind = "unchanged" | "added" | "deleted" | "modified" | "moved";

interface Row {
  key: string;
  kind: RowKind;
  before: Block | null;
  after: Block | null;
  wordDiff: WordDiffOp[] | null;
  moved: DiffChange["moved"];
  heading: string | null;
}

const KIND_LABEL: Record<Exclude<RowKind, "unchanged">, string> = {
  added: "Added",
  deleted: "Removed",
  modified: "Changed",
  moved: "Moved",
};
const KIND_TONE = { added: "success", deleted: "danger", modified: "warning", moved: "info" } as const;

/** Both versions in reading order: every paragraph of the later one, with removed ones where they used to be. */
export function comparisonRows(from: readonly Block[], to: readonly Block[], changes: readonly DiffChange[]): Row[] {
  const byId = new Map(changes.map((change) => [change.block_id, change]));
  const fromIndex = new Map(from.map((block, index) => [block.block_id, index]));
  const toIds = new Set(to.map((block) => block.block_id));
  const removed = from.map((block, index) => ({ block, index })).filter(({ block }) => !toIds.has(block.block_id));
  const rows: Row[] = [];
  let next = 0;
  const flushRemoved = (before: number) => {
    while (next < removed.length && (removed[next]?.index ?? Infinity) < before) {
      const { block } = removed[next] as { block: Block };
      rows.push({ key: `d:${block.block_id}`, kind: "deleted", before: block, after: null, wordDiff: null, moved: null, heading: byId.get(block.block_id)?.clause_heading ?? null });
      next++;
    }
  };
  for (const block of to) {
    const was = fromIndex.get(block.block_id);
    if (was !== undefined) flushRemoved(was);
    const change = byId.get(block.block_id);
    if (!change) {
      rows.push({ key: `u:${block.block_id}`, kind: "unchanged", before: block, after: block, wordDiff: null, moved: null, heading: null });
    } else {
      rows.push({
        key: `c:${block.block_id}`,
        kind: change.change as RowKind,
        before: change.before,
        after: change.after ?? block,
        wordDiff: change.word_diff,
        moved: change.moved,
        heading: change.clause_heading,
      });
    }
  }
  flushRemoved(Infinity);
  return rows;
}

function Paragraph({ block, children, className }: { block: Block; children: ReactNode; className?: string | undefined }) {
  return (
    <p
      className={cn(
        "doc-text break-words",
        block.type === "heading" && "font-semibold",
        block.type === "list_item" && "relative pl-5 before:absolute before:left-1 before:content-['•']",
        className,
      )}
      style={block.type === "list_item" && block.list ? { marginLeft: `${Math.max(0, block.list.depth) * 1.25}rem` } : undefined}
    >
      {children}
    </p>
  );
}

function Side({ row, side }: { row: Row; side: "before" | "after" }) {
  const block = side === "before" ? row.before : row.after;
  const empty = (
    <p className="text-sm text-muted-foreground italic">{side === "before" ? "Not in this version" : "Removed in this version"}</p>
  );
  if (!block) return empty;
  if (row.kind === "modified" && row.wordDiff) {
    return (
      <Paragraph block={block}>
        {row.wordDiff.map((part, index) =>
          part.op === "equal" ? (
            <span key={index}>{part.text}</span>
          ) : part.op === "delete" && side === "before" ? (
            <del key={index} className="rounded-sm bg-destructive-soft text-destructive decoration-1">
              {part.text}
            </del>
          ) : part.op === "insert" && side === "after" ? (
            <ins key={index} className="rounded-sm bg-success-soft text-success decoration-1 underline-offset-4">
              {part.text}
            </ins>
          ) : null,
        )}
      </Paragraph>
    );
  }
  const text = blockText(block) || "(empty paragraph)";
  if (row.kind === "deleted") {
    return (
      <Paragraph block={block}>
        <del className="rounded-sm bg-destructive-soft text-destructive decoration-1">{text}</del>
      </Paragraph>
    );
  }
  if (row.kind === "added") {
    return (
      <Paragraph block={block}>
        <ins className="rounded-sm bg-success-soft text-success no-underline">{text}</ins>
      </Paragraph>
    );
  }
  return (
    <Paragraph block={block} className={row.kind === "unchanged" ? "text-muted-foreground" : undefined}>
      {text}
    </Paragraph>
  );
}

function VersionHeading({ caseId, docId, label, revision }: { caseId: string; docId: string; label: string; revision: Revision }) {
  return (
    <div className="min-w-0">
      <p className="eyebrow">{label}</p>
      <AppLink
        dest={{ to: "history", caseId, docId, rev: revision.id }}
        className="font-serif text-lg font-semibold underline-offset-4 hover:underline"
        aria-label={`Open version ${revision.revision_no} in the version history`}
      >
        Version {revision.revision_no}
      </AppLink>
      <p className="truncate text-xs text-muted-foreground">
        <span className="font-mono">{revision.branch_name}</span> · {revision.author.display_name} · {formatDateTime(revision.created_at)}
      </p>
    </div>
  );
}

/**
 * X1 · two saved versions side by side, in reading order: the earlier on the left, the
 * later on the right. Changed paragraphs are marked word by word, added and removed ones
 * are shown against a gap on the other side, and unchanged ones can be folded away.
 * The changes come from the server's diff; the two full texts (D4) only place them.
 */
export function DocumentComparison({
  caseId,
  docId,
  fromId,
  toId,
  fromLabel,
  toLabel,
}: {
  caseId: string;
  docId: string;
  fromId: string;
  toId: string;
  fromLabel: string;
  toLabel: string;
}) {
  const loaded = useAsync(
    async (signal) => {
      const [diff, from, to] = await Promise.all([
        api.documents.diff(caseId, docId, { from: fromId, to: toId }, { signal }),
        api.documents.revision(caseId, docId, fromId, { signal }),
        api.documents.revision(caseId, docId, toId, { signal }),
      ]);
      return { diff, from, to };
    },
    [caseId, docId, fromId, toId],
  );
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [current, setCurrent] = useState(0);
  const changeRefs = useRef<(HTMLLIElement | null)[]>([]);

  const rows = useMemo(
    () => (loaded.status === "success" ? comparisonRows(loaded.data.from.content, loaded.data.to.content, loaded.data.diff.changes) : []),
    [loaded.status, loaded.data],
  );
  useEffect(() => setCurrent(0), [fromId, toId]);

  if (fromId === toId) {
    return <EmptyState title="Nothing to compare">Both sides are the same saved version.</EmptyState>;
  }
  if (loaded.status === "loading") {
    return (
      <div role="status" aria-label="Comparing versions" className="space-y-3">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }
  if (loaded.status === "error") {
    return <ErrorState error={loaded.error} onRetry={loaded.refetch} title="These versions could not be compared" />;
  }

  const { diff, from, to } = loaded.data;
  const { summary } = diff;
  const changed = rows.filter((row) => row.kind !== "unchanged");
  const go = (index: number) => {
    const next = (index + changed.length) % changed.length;
    setCurrent(next);
    const element = changeRefs.current[next];
    element?.scrollIntoView({ block: "center", behavior: "smooth" });
    element?.focus({ preventScroll: true });
  };

  // Fold each run of unchanged paragraphs into one line unless they are shown.
  const groups: ({ type: "row"; row: Row; changeIndex: number } | { type: "fold"; key: string; count: number })[] = [];
  let changeIndex = 0;
  for (const row of rows) {
    if (row.kind !== "unchanged") groups.push({ type: "row", row, changeIndex: changeIndex++ });
    else if (showUnchanged) groups.push({ type: "row", row, changeIndex: -1 });
    else {
      const last = groups.at(-1);
      if (last?.type === "fold") last.count++;
      else groups.push({ type: "fold", key: row.key, count: 1 });
    }
  }

  return (
    <section aria-label="Comparison of two versions">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {(
            [
              [summary.modified, "changed"],
              [summary.added, "added"],
              [summary.deleted, "removed"],
              [summary.moved, "moved"],
              [summary.unchanged, "unchanged"],
            ] as [number, string][]
          ).map(([count, label], index) => (
            <span key={label}>
              {index > 0 ? " · " : ""}
              <span className={cn(count > 0 && label !== "unchanged" && "font-medium text-foreground")}>
                {count} {label}
              </span>
            </span>
          ))}
          <span className="sr-only"> paragraphs</span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {summary.unchanged > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => setShowUnchanged((value) => !value)} aria-pressed={showUnchanged}>
              {showUnchanged ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              {showUnchanged ? "Hide unchanged text" : "Show unchanged text"}
            </Button>
          ) : null}
          {changed.length > 0 ? (
            <div className="flex items-center gap-1.5" role="group" aria-label="Move between changes">
              <Button size="sm" variant="outline" onClick={() => go(current - 1)} aria-label="Previous change">
                <ChevronUp aria-hidden />
              </Button>
              <span className="min-w-24 text-center text-sm tabular-nums" role="status">
                Change {current + 1} of {changed.length}
              </span>
              <Button size="sm" variant="outline" onClick={() => go(current + 1)} aria-label="Next change">
                <ChevronDown aria-hidden />
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="mt-4 overflow-hidden rounded-lg border bg-paper shadow-sheet">
        <div className="grid gap-4 border-b bg-secondary/40 px-4 py-3 md:grid-cols-2 md:gap-6">
          <VersionHeading caseId={caseId} docId={docId} label={fromLabel} revision={from} />
          <VersionHeading caseId={caseId} docId={docId} label={toLabel} revision={to} />
        </div>
        {changed.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">These two versions have the same text.</p>
        ) : null}
        <ol className="divide-y">
          {groups.map((group) =>
            group.type === "fold" ? (
              <li key={group.key} className="bg-secondary/30 px-4 py-1.5 text-center text-xs text-muted-foreground">
                {group.count} unchanged {group.count === 1 ? "paragraph" : "paragraphs"}
              </li>
            ) : (
              <li
                key={group.row.key}
                ref={(element) => {
                  if (group.changeIndex >= 0) changeRefs.current[group.changeIndex] = element;
                }}
                tabIndex={group.changeIndex >= 0 ? -1 : undefined}
                aria-current={group.changeIndex === current ? "true" : undefined}
                className={cn(
                  "px-4 py-3 outline-hidden",
                  group.changeIndex >= 0 && group.changeIndex === current && "bg-accent/30 ring-1 ring-primary/30 ring-inset",
                )}
              >
                {group.row.kind !== "unchanged" ? (
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <StatusBadge tone={KIND_TONE[group.row.kind]}>{KIND_LABEL[group.row.kind]}</StatusBadge>
                    {group.row.moved ? (
                      <span className="text-xs text-muted-foreground">
                        {group.row.kind === "moved" ? "From" : "Also moved from"} position {group.row.moved.from_index + 1} to position {group.row.moved.to_index + 1}
                      </span>
                    ) : null}
                    {group.row.heading ? <span className="eyebrow ml-auto text-right">{group.row.heading}</span> : null}
                  </div>
                ) : null}
                <div className="grid gap-3 md:grid-cols-2 md:gap-6">
                  <div className="min-w-0">
                    <p className="mb-1 text-xs text-muted-foreground md:hidden">{fromLabel}</p>
                    <Side row={group.row} side="before" />
                  </div>
                  <div className="min-w-0">
                    <p className="mb-1 text-xs text-muted-foreground md:hidden">{toLabel}</p>
                    <Side row={group.row} side="after" />
                  </div>
                </div>
              </li>
            ),
          )}
        </ol>
      </div>
    </section>
  );
}
