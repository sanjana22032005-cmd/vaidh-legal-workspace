import { Download, GitBranchPlus, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/data/badges";
import { ErrorState, NotFoundScreen } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { DocumentEditor } from "@/features/editor/DocumentEditor";
import { api, describeError, hasCode, type RevisionSummary } from "@/lib/api";
import { downloadBlob } from "@/lib/download";
import { formatDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks/useAsync";
import { useMutation } from "@/lib/hooks/useMutation";
import { DiffView } from "./DiffView";
import { kindLabel, lineage, shortHash, versionName } from "./labels";

const NONE = "none";
const noChange = () => undefined;

/** Characters that cannot be part of a file name on common systems. */
const fileSafe = (name: string) => name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Draft";

/**
 * D4 · one saved version, read-only, with its actions: export (D5), compare (X1), and for
 * people who can edit, restore (RS1) and a new branch from it (B2).
 */
export function RevisionPanel({
  caseId,
  docId,
  title,
  revisionId,
  compareId,
  others,
  canEdit,
  nameOf,
  onCompare,
  onRestore,
  onBranch,
}: {
  caseId: string;
  docId: string;
  title: string;
  revisionId: string;
  compareId: string | undefined;
  /** The versions this one can be compared with. */
  others: RevisionSummary[];
  canEdit: boolean;
  nameOf: (revisionId: string) => string;
  /** `swap` makes the compared version the one on show. */
  onCompare: (compareId: string | undefined, swap?: boolean) => void;
  onRestore: (revision: RevisionSummary) => void;
  onBranch: (revision: RevisionSummary) => void;
}) {
  const revision = useAsync(
    (signal) => api.documents.revision(caseId, docId, revisionId, { signal }),
    [caseId, docId, revisionId],
  );

  const exportDocx = useMutation(async (target: RevisionSummary) => {
    try {
      const file = await api.documents.exportRevision(caseId, docId, target.id);
      downloadBlob(file.blob, `${fileSafe(title)} - version ${target.revision_no}.docx`);
      toast.success(`${versionName(target)} downloaded`, { description: "A Word document of exactly this version." });
    } catch (error) {
      toast.error("The version could not be downloaded", { description: describeError(error).message });
    }
  });

  if (revision.status === "loading") {
    return (
      <div role="status" aria-label="Loading version" className="space-y-4">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-80 max-w-full" />
        <Skeleton className="h-[24rem] w-full" />
      </div>
    );
  }
  if (revision.status === "error") {
    // A version of another draft is the same as one that does not exist.
    if (hasCode(revision.error, "not_found")) return <NotFoundScreen />;
    return <ErrorState error={revision.error} onRetry={revision.refetch} title="This version could not be loaded" />;
  }

  const current = revision.data;
  return (
    <article aria-label={versionName(current)}>
      <header className="rounded-lg border bg-card p-5 shadow-sheet">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-serif text-2xl font-semibold">{versionName(current)}</h3>
          <StatusBadge tone={current.kind === "merge" ? "primary" : current.kind === "restore" ? "info" : "neutral"}>
            {kindLabel(current.kind)}
          </StatusBadge>
          <StatusBadge>Read only</StatusBadge>
        </div>
        <p className={current.change_note ? "mt-2 text-sm" : "mt-2 text-sm text-muted-foreground italic"}>
          {current.change_note || "No note"}
        </p>
        <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="eyebrow">Saved by</dt>
            <dd className="mt-1">
              {current.author.display_name} · {formatDateTime(current.created_at)}
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Branch</dt>
            <dd className="mt-1 font-mono text-xs break-all">{current.branch_name}</dd>
          </div>
          <div>
            <dt className="eyebrow">Built on</dt>
            <dd className="mt-1">{lineage(current, nameOf)}</dd>
          </div>
          <div>
            <dt className="eyebrow">Content fingerprint</dt>
            <dd className="mt-1 font-mono text-xs" title={current.content_hash}>
              {shortHash(current.content_hash)}
            </dd>
          </div>
        </dl>

        <div className="mt-5 flex flex-wrap items-center gap-2 border-t pt-4">
          <Select
            value={compareId ?? NONE}
            onValueChange={(next) => onCompare(next === NONE ? undefined : next)}
            disabled={others.length === 0}
          >
            <SelectTrigger className="h-9 w-56 bg-paper" aria-label="Compare with">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>Compare with…</SelectItem>
              {others.map((other) => (
                <SelectItem key={other.id} value={other.id}>
                  {versionName(other)} · {other.branch_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={() => void exportDocx.mutate(current)} disabled={exportDocx.pending}>
            {exportDocx.pending ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
            Download as Word
          </Button>
          {canEdit ? (
            <>
              <Button variant="outline" onClick={() => onBranch(current)}>
                <GitBranchPlus aria-hidden /> New branch from here
              </Button>
              <Button variant="outline" onClick={() => onRestore(current)}>
                <RotateCcw aria-hidden /> Restore…
              </Button>
            </>
          ) : null}
        </div>
      </header>

      <div className="mt-5">
        {compareId && compareId !== current.id ? (
          <DiffView
            caseId={caseId}
            docId={docId}
            fromId={compareId}
            toId={current.id}
            onSwap={() => onCompare(current.id, true)}
            onClose={() => onCompare(undefined)}
          />
        ) : current.content.length === 0 ? (
          <p className="rounded-lg border border-dashed bg-paper px-6 py-12 text-center text-sm text-muted-foreground">
            This version has no text.
          </p>
        ) : (
          <DocumentEditor
            // A version never changes; a different version is a different text.
            key={current.id}
            initialBlocks={current.content}
            editable={false}
            onChange={noChange}
            label={`Text of ${versionName(current).toLowerCase()}`}
          />
        )}
      </div>
    </article>
  );
}
