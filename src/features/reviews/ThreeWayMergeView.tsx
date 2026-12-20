import { AlertTriangle, CircleCheck, FileDiff, Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@/components/data/badges";
import { EmptyState } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import type { Block, Branch, MergeConflict, MergePreview, ReviewRef, ReviewRequest, Revision, UpdateResolutionsResponse } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { blockText } from "@/lib/sync/blocks";
import { cn } from "@/lib/utils";
import { ConflictResolutionPanel } from "./ConflictResolutionPanel";
import { autoMergedLabel, conflictCounts, conflictLabel } from "./model";
import { ProblemNotice } from "./parts";

export interface MergeRevisions {
  base: Revision;
  left: Revision;
  right: Revision;
}

function VersionCard({ caseId, docId, role, hint, revision }: { caseId: string; docId: string; role: string; hint: string; revision: Revision }) {
  return (
    <div className="min-w-0 rounded-lg border bg-paper p-4">
      <p className="eyebrow">{role}</p>
      <AppLink dest={{ to: "history", caseId, docId, rev: revision.id }} className="mt-1 block font-serif text-xl font-semibold underline-offset-4 hover:underline">
        Version {revision.revision_no}
      </AppLink>
      <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{revision.branch_name}</p>
      <p className="mt-2 text-xs text-muted-foreground">
        {revision.author.display_name} · {formatDateTime(revision.created_at)}
      </p>
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{hint}</p>
    </div>
  );
}

function ConflictButton({ conflict, index, selected, resolved, onSelect }: { conflict: MergeConflict; index: number; selected: boolean; resolved: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "grid w-full grid-cols-[auto_minmax(0,1fr)] items-start gap-2.5 rounded-md border px-3 py-2.5 text-left text-sm transition-colors hover:bg-secondary/60",
        selected && "border-primary/50 bg-accent/40",
      )}
    >
      {resolved ? <CircleCheck className="mt-0.5 size-4 text-success" aria-hidden /> : <AlertTriangle className="mt-0.5 size-4 text-warning" aria-hidden />}
      <span className="min-w-0">
        <span className="block truncate font-medium">
          Conflict {index + 1}
          {conflict.clause_heading ? `: ${conflict.clause_heading}` : ""}
        </span>
        <span className="block truncate text-xs text-muted-foreground">{conflictLabel(conflict.type)}</span>
      </span>
    </button>
  );
}

/**
 * X2–X4 · the three-way merge of a review: the version both drafts started from, the two
 * drafts' saved versions, what merged by itself, what conflicts, and the combined text once
 * every conflict is decided. All of it is what the server computed and stored; this screen
 * only shows it and sends decisions.
 */
export function ThreeWayMergeView({
  caseId,
  reviewRef,
  review,
  target,
  source,
  preview,
  result,
  revisions,
  outdated,
  canEdit,
  preparing,
  prepareError,
  onPrepare,
  onReload,
  nameOf,
  onResolved,
  selectedConflictId,
  onSelectConflict,
}: {
  caseId: string;
  reviewRef: ReviewRef;
  review: ReviewRequest;
  target: Branch | undefined;
  source: Branch | undefined;
  preview: MergePreview | null;
  /** The combined text; null while a conflict is undecided. */
  result: Block[] | null;
  revisions: MergeRevisions | null;
  /** The preview was made for versions that are no longer the drafts' latest. */
  outdated: boolean;
  canEdit: boolean;
  preparing: boolean;
  prepareError: unknown;
  onPrepare: () => void;
  onReload: () => void;
  nameOf: (userId: string) => string;
  onResolved: (response: UpdateResolutionsResponse) => void;
  selectedConflictId: string | undefined;
  onSelectConflict: (conflictId: string) => void;
}) {
  const [showResult, setShowResult] = useState(false);
  const merged = review.state === "merged";
  const docId = review.document_id;
  const targetName = target?.name ?? "target branch";
  const sourceName = source?.name ?? "source branch";

  const prepareButton = (label: string) =>
    canEdit && !merged ? (
      <Button onClick={onPrepare} disabled={preparing}>
        {preparing ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
        {label}
      </Button>
    ) : undefined;

  const unsaved = !merged ? [target?.dirty ? `The target draft (${targetName}) has edits that are not in a saved version.` : null, source?.dirty ? `The source draft (${sourceName}) has edits that are not in a saved version.` : null].filter((item): item is string => item !== null) : [];

  if (!preview || !revisions) {
    return (
      <div className="space-y-4">
        {prepareError ? <ProblemNotice error={prepareError} onReload={onReload} /> : null}
        <EmptyState icon={<FileDiff className="size-5" aria-hidden />} title="No merge preview yet" action={prepareButton("Prepare merge preview")}>
          {canEdit
            ? "The preview works out what the two drafts changed since their shared starting version, merges what does not clash, and lists what does."
            : "An editor or partner prepares the merge preview. Once it exists you can read it here."}
        </EmptyState>
      </div>
    );
  }

  const counts = conflictCounts(preview);
  const unresolved = preview.conflicts.filter((conflict) => !preview.resolutions[conflict.conflict_id]);
  const resolved = preview.conflicts.filter((conflict) => preview.resolutions[conflict.conflict_id]);
  const selectedIndex = Math.max(0, preview.conflicts.findIndex((conflict) => conflict.conflict_id === (selectedConflictId ?? unresolved[0]?.conflict_id)));
  const selected = preview.conflicts[selectedIndex];
  const step = (delta: number) => {
    const next = preview.conflicts[(selectedIndex + delta + preview.conflicts.length) % preview.conflicts.length];
    if (next) onSelectConflict(next.conflict_id);
  };
  // The wording an automatic merge took: from the draft that made the change, else the starting text.
  const textOf = (blockId: string, kind: string): string => {
    const order = kind.startsWith("left")
      ? [revisions.left.content, revisions.base.content, revisions.right.content]
      : kind.includes("deleted")
        ? [revisions.base.content, revisions.left.content, revisions.right.content]
        : [revisions.right.content, revisions.left.content, revisions.base.content];
    for (const content of order) {
      const block = content.find((item) => item.block_id === blockId);
      if (block) return blockText(block);
    }
    return "";
  };
  const locationOf = (conflict: MergeConflict): string => {
    const index = [revisions.left.content, revisions.right.content, revisions.base.content].map((content) => content.findIndex((block) => block.block_id === conflict.block_id)).find((position) => position >= 0);
    return [conflict.clause_heading ? `Under “${conflict.clause_heading}”` : null, index !== undefined ? `paragraph ${index + 1}` : null].filter(Boolean).join(", ") || "Position unknown";
  };
  const lockedReason = merged
    ? "This review is merged; its decisions are kept as a record and cannot be changed."
    : outdated
      ? "This preview is out of date, so decisions cannot be saved against it. Prepare a new preview first."
      : !canEdit
        ? "Resolving conflicts needs an editor or partner on this case."
        : null;

  return (
    <div className="space-y-6">
      {prepareError ? <ProblemNotice error={prepareError} onReload={onReload} /> : null}

      {outdated && !merged ? (
        <div role="alert" className="flex flex-col gap-3 rounded-md border border-warning/25 bg-warning-soft px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <div className="flex gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <div>
              <p className="font-medium text-warning">This preview is out of date</p>
              <p className="mt-0.5 text-foreground/90">
                One of the drafts has a newer saved version than the ones compared below. Nothing can be approved or merged from this preview.
              </p>
            </div>
          </div>
          {prepareButton("Prepare a new preview") ?? <p className="shrink-0 text-xs text-muted-foreground">An editor or partner can prepare a new one.</p>}
        </div>
      ) : null}

      {unsaved.length > 0 ? (
        <div role="status" className="flex gap-2.5 rounded-md border border-warning/25 bg-warning-soft px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <div>
            {unsaved.map((line) => (
              <p key={line}>{line}</p>
            ))}
            <p className="mt-1 text-foreground/90">
              Unsaved edits are not part of the merge. Unsaved edits on the target draft also block the merge until a version is saved.
            </p>
          </div>
        </div>
      ) : null}

      <section aria-label="Versions being merged">
        <div className="grid gap-3 md:grid-cols-3">
          <VersionCard caseId={caseId} docId={docId} role="Base" hint="The version both drafts started from. Each draft's changes are measured against it." revision={revisions.base} />
          <VersionCard caseId={caseId} docId={docId} role="Target" hint={`The draft the changes go into (${targetName}).`} revision={revisions.left} />
          <VersionCard caseId={caseId} docId={docId} role="Source" hint={`The draft the changes come from (${sourceName}).`} revision={revisions.right} />
        </div>
      </section>

      <section aria-label="Merge summary" className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border bg-paper p-4">
          <p className="text-xs text-muted-foreground">Merged automatically</p>
          <p className="mt-1 font-serif text-3xl font-semibold tabular-nums">{preview.auto_merged.length}</p>
          <p className="mt-1 text-xs text-muted-foreground">Changes that do not clash</p>
        </div>
        <div className="rounded-lg border bg-paper p-4">
          <p className="text-xs text-muted-foreground">Conflicts</p>
          <p className="mt-1 font-serif text-3xl font-semibold tabular-nums">{counts.total}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {counts.total === 0 ? "The drafts do not clash" : `${counts.resolved} resolved, ${counts.unresolved} unresolved`}
          </p>
        </div>
        <div className="rounded-lg border bg-paper p-4">
          <p className="text-xs text-muted-foreground">Combined text</p>
          <div className="mt-2">
            {preview.is_complete ? (
              <StatusBadge tone="success" icon={<CircleCheck aria-hidden />}>
                Complete
              </StatusBadge>
            ) : (
              <StatusBadge tone="warning">Waiting for decisions</StatusBadge>
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {preview.is_complete ? "Every conflict is decided; this text can be approved." : "It cannot be approved or merged until every conflict is decided."}
          </p>
        </div>
      </section>

      {preview.conflicts.length > 0 && selected ? (
        <section aria-label="Conflicts" className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <div className="space-y-4">
            <div>
              <h4 className="eyebrow">Unresolved ({unresolved.length})</h4>
              {unresolved.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">Every conflict has a decision.</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {unresolved.map((conflict) => (
                    <li key={conflict.conflict_id}>
                      <ConflictButton
                        conflict={conflict}
                        index={preview.conflicts.indexOf(conflict)}
                        selected={conflict.conflict_id === selected.conflict_id}
                        resolved={false}
                        onSelect={() => onSelectConflict(conflict.conflict_id)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h4 className="eyebrow">Resolved ({resolved.length})</h4>
              {resolved.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">None yet.</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {resolved.map((conflict) => (
                    <li key={conflict.conflict_id}>
                      <ConflictButton
                        conflict={conflict}
                        index={preview.conflicts.indexOf(conflict)}
                        selected={conflict.conflict_id === selected.conflict_id}
                        resolved
                        onSelect={() => onSelectConflict(conflict.conflict_id)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <ConflictResolutionPanel
            reviewRef={reviewRef}
            preview={preview}
            conflict={selected}
            position={selectedIndex + 1}
            total={preview.conflicts.length}
            onPrevious={() => step(-1)}
            onNext={() => step(1)}
            targetName={targetName}
            sourceName={sourceName}
            location={locationOf(selected)}
            canResolve={lockedReason === null}
            lockedReason={lockedReason}
            nameOf={nameOf}
            onSaved={onResolved}
            onReload={onReload}
            onNewPreview={canEdit && !merged ? onPrepare : undefined}
          />
        </section>
      ) : null}

      <section aria-label="Merged automatically">
        <h4 className="eyebrow">Merged automatically ({preview.auto_merged.length})</h4>
        {preview.auto_merged.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">Nothing merged by itself.</p>
        ) : (
          <ul className="mt-2 divide-y rounded-lg border bg-paper">
            {preview.auto_merged.map((item) => (
              <li key={`${item.block_id}:${item.kind}`} className="px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium">{autoMergedLabel(item)}</p>
                  {item.clause_heading ? <p className="eyebrow">{item.clause_heading}</p> : null}
                </div>
                {textOf(item.block_id, item.kind) ? <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{textOf(item.block_id, item.kind)}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Combined text">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="eyebrow">Combined text</h4>
          {result ? (
            <Button size="sm" variant="ghost" onClick={() => setShowResult((value) => !value)} aria-expanded={showResult}>
              {showResult ? "Hide the combined text" : "Read the combined text"}
            </Button>
          ) : null}
        </div>
        {!result ? (
          <p className="mt-2 text-sm text-muted-foreground">
            The server produces the combined text once every conflict has a decision. Until then there is nothing to approve.
          </p>
        ) : showResult ? (
          <div className="mt-2 space-y-3 rounded-lg border bg-paper p-5 shadow-sheet">
            {result.map((block) => (
              <p key={block.block_id} className={cn("doc-text break-words", block.type === "heading" && "font-semibold", block.type === "list_item" && "pl-5")}>
                {blockText(block) || "\u00a0"}
              </p>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            {result.length} paragraphs. This is exactly what a partner approves and what the merge will save{merged ? " (and did save)" : ""}.
          </p>
        )}
      </section>

      {!outdated && !merged && canEdit ? (
        <p className="text-xs text-muted-foreground">
          Preview prepared by {preview.created_by.display_name}, {formatDateTime(preview.created_at)}. It stays valid until either draft gets a new saved version.
        </p>
      ) : null}
    </div>
  );
}
