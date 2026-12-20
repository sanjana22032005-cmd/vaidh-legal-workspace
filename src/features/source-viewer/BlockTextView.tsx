import { useEffect, useRef } from "react";
import { EmptyState, ErrorState } from "@/components/feedback/states";
import { Skeleton } from "@/components/ui/skeleton";
import { api, type SourceBlock } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 200;

/** S5 has no cursor; further passages are asked for with `from_ordinal`. */
async function loadAllBlocks(
  caseId: string,
  fileId: string,
  signal: AbortSignal,
): Promise<SourceBlock[]> {
  const all: SourceBlock[] = [];
  let from: number | undefined;
  for (;;) {
    const { items } = await api.sources.blocks(
      caseId,
      fileId,
      { limit: PAGE_SIZE, ...(from !== undefined ? { from_ordinal: from } : {}) },
      { signal },
    );
    all.push(...items);
    const last = items.at(-1);
    if (items.length < PAGE_SIZE || !last) return all;
    from = last.ordinal + 1;
  }
}

/** The file's parsed text, passage by passage, with the passage a link points at marked. */
export function BlockTextView({
  caseId,
  fileId,
  highlight,
}: {
  caseId: string;
  fileId: string;
  highlight: number | undefined;
}) {
  const blocks = useAsync((signal) => loadAllBlocks(caseId, fileId, signal), [caseId, fileId]);
  const marked = useRef<HTMLLIElement>(null);
  const ready = blocks.status === "success";

  useEffect(() => {
    if (ready && highlight !== undefined) marked.current?.scrollIntoView({ block: "center" });
  }, [ready, highlight]);

  if (blocks.status === "loading") {
    return (
      <div
        role="status"
        aria-label="Loading text"
        className="space-y-4 rounded-lg border bg-paper p-8"
      >
        <Skeleton className="h-6 w-1/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-4/5" />
      </div>
    );
  }
  if (blocks.status === "error") {
    return (
      <div className="rounded-lg border bg-paper">
        <ErrorState
          error={blocks.error}
          onRetry={blocks.refetch}
          title="The text could not be loaded"
        />
      </div>
    );
  }
  if (blocks.data.length === 0) {
    return (
      <div className="rounded-lg border bg-paper">
        <EmptyState title="No text was found in this file">
          The file may contain only images. Download the original to read it.
        </EmptyState>
      </div>
    );
  }

  return (
    <ol className="rounded-lg border bg-paper px-4 py-8 shadow-sheet sm:px-8">
      {blocks.data.map((block, index) => {
        const previous = blocks.data[index - 1];
        const newPage = block.page !== null && block.page !== previous?.page;
        const isHeading = block.heading_path !== null && block.text === block.heading_path;
        const isMarked = block.ordinal === highlight;
        return (
          <li key={block.ordinal} ref={isMarked ? marked : undefined}>
            {newPage ? (
              <p className="eyebrow mt-6 mb-3 border-t pt-4 first:mt-0 first:border-t-0 first:pt-0">
                Page {block.page}
              </p>
            ) : null}
            <div
              className={cn(
                "grid grid-cols-[2.25rem_minmax(0,1fr)] gap-3 rounded-sm px-2 py-1.5",
                isMarked ? "bg-warning-soft outline-1 outline-warning/40" : "",
              )}
            >
              <span
                className="pt-1.5 text-right font-mono text-[0.6875rem] text-muted-foreground select-none"
                aria-label={`Passage ${block.ordinal}`}
              >
                {block.ordinal}
              </span>
              <p
                className={cn(
                  "doc-text max-w-[68ch]",
                  index === 0 && block.heading_path === null ? "text-2xl font-semibold" : "",
                  isHeading ? "font-semibold" : "",
                )}
              >
                {block.text}
                {isMarked ? (
                  <span className="sr-only"> (the passage you followed a link to)</span>
                ) : null}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
