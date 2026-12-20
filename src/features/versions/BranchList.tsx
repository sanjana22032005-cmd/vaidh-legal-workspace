import { ArrowUpRight } from "lucide-react";
import { StatusBadge } from "@/components/data/badges";
import { AppLink } from "@/components/nav/AppLink";
import type { Branch, RevisionSummary } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { versionName } from "./labels";

/**
 * B1 · the draft's branches: name, who started each and when, its latest saved version and
 * whether it has changes that are not in a saved version. Choosing one filters the timeline.
 */
export function BranchList({
  caseId,
  docId,
  branches,
  selectedId,
  headOf,
  onSelect,
}: {
  caseId: string;
  docId: string;
  branches: Branch[];
  /** The branch whose history is shown; undefined for all branches. */
  selectedId: string | undefined;
  headOf: (branch: Branch) => RevisionSummary | undefined;
  onSelect: (branchId: string | undefined) => void;
}) {
  const row = "block w-full rounded-lg border bg-card px-3.5 py-3 text-left shadow-sheet transition-colors hover:border-foreground/30";
  const active = "border-primary ring-1 ring-primary";
  return (
    <ul className="space-y-2" aria-label="Branches">
      <li>
        <button
          type="button"
          aria-pressed={selectedId === undefined}
          onClick={() => onSelect(undefined)}
          className={cn(row, "py-2.5 text-sm font-medium", selectedId === undefined && active)}
        >
          All branches
          <span className="ml-1.5 font-normal text-muted-foreground">· every saved version</span>
        </button>
      </li>
      {branches.map((branch) => {
        const head = headOf(branch);
        const selected = branch.id === selectedId;
        return (
          <li key={branch.id} className="relative">
            <button
              type="button"
              aria-pressed={selected}
              aria-label={`Show the history of ${branch.name}`}
              onClick={() => onSelect(branch.id)}
              className={cn(row, "pr-24", selected && active)}
            >
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-sm font-medium break-all">{branch.name}</span>
                {branch.is_default ? <StatusBadge tone="primary">Main line</StatusBadge> : null}
              </span>
              <span className="mt-1.5 flex flex-wrap gap-1.5">
                {branch.dirty ? (
                  <StatusBadge tone="warning">Changes not in a saved version</StatusBadge>
                ) : (
                  <StatusBadge tone="success">Matches its latest version</StatusBadge>
                )}
              </span>
              <span className="mt-1.5 block text-xs text-muted-foreground">
                Started by {branch.created_by.display_name} · {formatDate(branch.created_at)}
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Latest:{" "}
                {head ? (
                  <>
                    {versionName(head)} · {head.author.display_name} · {formatDate(head.created_at)}
                  </>
                ) : (
                  "not loaded"
                )}
              </span>
            </button>
            <AppLink
              dest={{ to: "document", caseId, docId, branch: branch.id }}
              aria-label={`Open ${branch.name} in the editor`}
              className="absolute top-3 right-3 inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline"
            >
              Open draft <ArrowUpRight className="size-3.5" aria-hidden />
            </AppLink>
          </li>
        );
      })}
    </ul>
  );
}
