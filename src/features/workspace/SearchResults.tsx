import { SearchX } from "lucide-react";
import type { ReactNode } from "react";
import { StatusBadge } from "@/components/data/badges";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { api, hasCode, type SearchHit, type SearchScope } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";

/** The snippet is plain text; the server marks the matches with [start, end) offsets. */
function Snippet({ hit }: { hit: SearchHit }) {
  const parts: ReactNode[] = [];
  let at = 0;
  const ranges = [...hit.highlights].sort((a, b) => a[0] - b[0]);
  ranges.forEach(([start, end], i) => {
    if (start < at || end > hit.snippet.length) return;
    parts.push(hit.snippet.slice(at, start));
    parts.push(
      <mark key={i} className="rounded-xs bg-warning-soft px-0.5 text-foreground">
        {hit.snippet.slice(start, end)}
      </mark>,
    );
    at = end;
  });
  parts.push(hit.snippet.slice(at));
  return (
    <p className="mt-1.5 font-serif text-[0.9375rem] leading-relaxed text-foreground/85">{parts}</p>
  );
}

function Hit({ caseId, hit }: { caseId: string; hit: SearchHit }) {
  const body = (
    <>
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-foreground group-hover:text-primary">{hit.title}</span>
        <StatusBadge>{hit.kind === "source" ? "Source file" : "Draft"}</StatusBadge>
        {hit.label ? <StatusBadge tone="warning">{hit.label}</StatusBadge> : null}
        <span className="text-xs text-muted-foreground">
          {hit.page !== null ? `Page ${hit.page}` : null}
          {hit.page !== null && hit.block_ordinal !== null ? " · " : null}
          {hit.block_ordinal !== null ? `Passage ${hit.block_ordinal}` : null}
        </span>
      </span>
      <Snippet hit={hit} />
    </>
  );
  if (hit.kind === "source") {
    return (
      <AppLink
        dest={{
          to: "source",
          caseId,
          fileId: hit.source_file_id,
          view: "text",
          ...(hit.block_ordinal !== null ? { block: hit.block_ordinal } : {}),
        }}
        className="group block px-4 py-3 transition-colors hover:bg-accent/50"
      >
        {body}
      </AppLink>
    );
  }
  return (
    <AppLink
      dest={{
        to: "document",
        caseId,
        docId: hit.document_id,
      }}
      className="group block px-4 py-3 transition-colors hover:bg-accent/50"
    >
      {body}
    </AppLink>
  );
}

/** W2 · search inside this case only. */
export function SearchResults({
  caseId,
  q,
  scope,
  onClear,
}: {
  caseId: string;
  q: string;
  scope: SearchScope;
  onClear: () => void;
}) {
  const results = useAsync(
    (signal) => api.workspace.search(caseId, { q, scope }, { signal }),
    [caseId, q, scope],
  );

  if (results.status === "loading") return <ListSkeleton rows={3} />;
  if (results.status === "error") {
    if (hasCode(results.error, "validation_error")) {
      return <EmptyState title="Type at least two characters to search" />;
    }
    return (
      <ErrorState
        error={results.error}
        onRetry={results.refetch}
        title="The search could not be run"
      />
    );
  }
  if (results.data.items.length === 0) {
    return (
      <EmptyState
        icon={<SearchX className="size-5" aria-hidden />}
        title="No matches in this case"
        action={
          <button
            type="button"
            onClick={onClear}
            className="text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            Clear search
          </button>
        }
      >
        Nothing in this case contains “{q}”. Search looks at the text of source files and drafts.
      </EmptyState>
    );
  }
  return (
    <ul className="divide-y" aria-label="Search results">
      {results.data.items.map((hit, i) => (
        <li
          key={`${hit.kind}-${hit.kind === "source" ? hit.source_file_id : ""}-${hit.block_ordinal}-${i}`}
        >
          <Hit caseId={caseId} hit={hit} />
        </li>
      ))}
    </ul>
  );
}
