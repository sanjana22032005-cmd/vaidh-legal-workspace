import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  api,
  describeError,
  hasCode,
  isMoveConflictYours,
  type Block,
  type BranchRef,
  type ConflictChoice,
  type EditConflictGroup,
  type EditConflictYours,
} from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useMutation } from "@/lib/hooks/useMutation";
import { blockText } from "@/lib/sync/blocks";
import { cn } from "@/lib/utils";

type Conflict = EditConflictGroup["conflicts"][number];
interface Choice {
  choice: ConflictChoice;
  text: string;
}

function Side({
  label,
  block,
  selected,
  disabled,
  onSelect,
}: {
  label: string;
  block: EditConflictYours;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  const isMove = isMoveConflictYours(block);
  const summary = isMove
    ? block.after_block_id
      ? `Move this block after ${block.after_block_id.slice(0, 8)}…`
      : "Move this block to the start of the document"
    : block
      ? blockText(block) || "(empty)"
      : "Removed";
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "block w-full rounded-md border bg-paper px-3 py-2.5 text-left transition-colors disabled:cursor-default",
        selected ? "border-primary ring-1 ring-primary" : "enabled:hover:border-foreground/30",
      )}
    >
      <span className="eyebrow">{label}</span>
      <span
        className={cn(
          "mt-1 block font-serif text-sm leading-relaxed",
          (!block || isMove) && "text-muted-foreground italic",
        )}
      >
        {summary}
      </span>
    </button>
  );
}

function ConflictGroup({
  group,
  branchRef,
  mine,
  canResolve,
  onShowBlock,
  onResolved,
  onChangedAgain,
}: {
  group: EditConflictGroup;
  branchRef: BranchRef;
  mine: boolean;
  canResolve: boolean;
  onShowBlock: (blockId: string) => void;
  onResolved: () => void;
  onChangedAgain: () => void;
}) {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const set = (blockId: string, next: Choice) => setChoices((prev) => ({ ...prev, [blockId]: next }));
  const complete = group.conflicts.every((c) => {
    const picked = choices[c.block_id];
    return picked && (picked.choice !== "custom" || picked.text.trim() !== "");
  });

  const resolve = useMutation(async () => {
    const resolutions = group.conflicts.map((conflict: Conflict) => {
      const picked = choices[conflict.block_id];
      if (picked?.choice === "custom") {
        // The edited text keeps the block's place and kind; it is sent as plain text.
        const yoursBlock = isMoveConflictYours(conflict.yours) ? null : conflict.yours;
        const template = yoursBlock ?? conflict.theirs;
        const block: Block = {
          block_id: conflict.block_id,
          type: template?.type ?? "paragraph",
          level: template?.level ?? null,
          list: template?.list ?? null,
          lang: template?.lang ?? null,
          runs: [{ text: picked.text.trim(), bold: false, italic: false }],
        };
        return { block_id: conflict.block_id, choice: "custom" as const, block };
      }
      return { block_id: conflict.block_id, choice: picked?.choice === "yours" ? ("yours" as const) : ("theirs" as const) };
    });
    try {
      await api.branches.resolveEditConflict(branchRef, group.op_id, { resolutions });
      toast.success("Conflict resolved", { description: "Both texts stay on record." });
      onResolved();
    } catch (error) {
      if (hasCode(error, "edit_conflict_changed")) {
        toast.error("The text changed again", { description: "Check the current wording and choose again." });
        setChoices({});
        onChangedAgain();
      } else if (hasCode(error, "state_transition_invalid")) {
        toast.info("Someone already resolved this conflict.");
        onResolved();
      } else {
        toast.error(describeError(error).message);
      }
    }
  });

  const who = mine ? "Your" : `${group.author.display_name}'s`;

  return (
    <li className="panel p-4">
      <p className="text-sm">
        <span className="font-medium">{who} edit</span> could not be applied because the text had already changed.
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">{formatDateTime(group.created_at)}</p>

      {group.conflicts.map((conflict) => {
        const picked = choices[conflict.block_id];
        return (
          <div key={conflict.block_id} className="mt-4 space-y-2" role="radiogroup" aria-label="Which text to keep">
            <Side
              label="Current text in the draft"
              block={conflict.theirs}
              selected={picked?.choice === "theirs"}
              disabled={!canResolve || resolve.pending}
              onSelect={() => set(conflict.block_id, { choice: "theirs", text: "" })}
            />
            <Side
              label={`${who} text`}
              block={conflict.yours}
              selected={picked?.choice === "yours"}
              disabled={!canResolve || resolve.pending}
              onSelect={() => set(conflict.block_id, { choice: "yours", text: "" })}
            />
            {canResolve ? (
              picked?.choice === "custom" ? (
                <Textarea
                  aria-label="Edited text"
                  autoFocus
                  rows={4}
                  className="bg-paper font-serif text-sm"
                  value={picked.text}
                  onChange={(e) => set(conflict.block_id, { choice: "custom", text: e.target.value })}
                />
              ) : (
                <button
                  type="button"
                  className="text-sm font-medium text-primary underline-offset-4 hover:underline"
                  onClick={() =>
                    set(conflict.block_id, {
                      choice: "custom",
                      text: blockText(
                        (isMoveConflictYours(conflict.yours) ? null : conflict.yours) ??
                          conflict.theirs ?? { runs: [] },
                      ),
                    })
                  }
                >
                  Write a different wording
                </button>
              )
            ) : null}
            {conflict.theirs ? (
              <button
                type="button"
                className="block text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                onClick={() => onShowBlock(conflict.block_id)}
              >
                Show in the draft
              </button>
            ) : null}
          </div>
        );
      })}

      {canResolve ? (
        <Button className="mt-4 w-full" disabled={!complete || resolve.pending} onClick={() => void resolve.mutate(undefined)}>
          {resolve.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
          Apply choice
        </Button>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">Only people who can edit the draft can decide this.</p>
      )}
    </li>
  );
}

/**
 * B7 + B8: edits the server refused because the text had changed. Both wordings are
 * kept on the server until someone chooses; nothing is overwritten silently.
 */
export function EditConflictsPanel({
  branchRef,
  userId,
  canResolve,
  reloadKey,
  onShowBlock,
  onResolved,
  onCount,
}: {
  branchRef: BranchRef;
  userId: string;
  canResolve: boolean;
  /** Changes whenever the list may be out of date. */
  reloadKey: string;
  onShowBlock: (blockId: string) => void;
  onResolved: () => void;
  onCount: (count: number) => void;
}) {
  const { caseId, documentId, branchId } = branchRef;
  const [groups, setGroups] = useState<EditConflictGroup[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);

  // Reloaded quietly: the list stays on screen while the next copy arrives.
  useEffect(() => {
    const controller = new AbortController();
    api.branches.editConflicts({ caseId, documentId, branchId }, { status: "conflicted" }, { signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return;
        setGroups(result.items);
        setFailed(false);
        onCount(result.items.length);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [caseId, documentId, branchId, reloadKey, nonce, onCount]);

  if (groups === null) {
    return failed ? (
      <p className="text-sm text-muted-foreground">
        Edit conflicts could not be loaded.{" "}
        <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => setNonce((n) => n + 1)}>
          Try again
        </button>
      </p>
    ) : null;
  }
  if (groups.length === 0) return null;

  return (
    <section aria-label="Edit conflicts" id="edit-conflicts" className="scroll-mt-16">
      <h3 className="eyebrow flex items-baseline gap-2">
        Edit conflicts <span className="font-normal tabular-nums">{groups.length}</span>
      </h3>
      <ul className="mt-2.5 space-y-3">
        {groups.map((group) => (
          <ConflictGroup
            key={group.op_id}
            group={group}
            branchRef={branchRef}
            mine={group.author.id === userId}
            canResolve={canResolve}
            onShowBlock={onShowBlock}
            onResolved={() => {
              setNonce((n) => n + 1);
              onResolved();
            }}
            onChangedAgain={() => setNonce((n) => n + 1)}
          />
        ))}
      </ul>
    </section>
  );
}
