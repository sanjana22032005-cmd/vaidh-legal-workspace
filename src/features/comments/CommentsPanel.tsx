import { AlertCircle, Check, CornerDownRight, Loader2, MessageSquarePlus, RotateCcw, RotateCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { StatusBadge, UserAvatar } from "@/components/data/badges";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, describeError, type Block, type BranchRef, type Comment, type CreateCommentRequest } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks/useAsync";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";
import { blockText } from "@/lib/sync/blocks";
import { cn } from "@/lib/utils";
import type { BlockAnchor } from "@/features/editor/DocumentEditor";
import { buildThreads, filterThreads, openCountsByBlock, type CommentThread, type ThreadFilter } from "./threads";

const MAX_BODY = 10_000;
const REFRESH_MS = 15_000;
const CONTEXT = 32;

const FILTERS: { value: ThreadFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];

function ErrorLine({ error }: { error: unknown }) {
  return (
    <p role="alert" className="flex gap-1.5 text-xs text-destructive">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      {describeError(error).message}
    </p>
  );
}

function CommentBody({ comment }: { comment: Comment }) {
  return (
    <div className="flex gap-2.5">
      <UserAvatar name={comment.author.display_name} className="size-6 text-[0.625rem]" />
      <div className="min-w-0 flex-1">
        <p className="text-xs">
          <span className="font-medium text-foreground">{comment.author.display_name}</span>
          <span className="text-muted-foreground"> · {formatDateTime(comment.created_at)}</span>
        </p>
        <p className="mt-1 text-sm leading-relaxed break-words whitespace-pre-wrap">{comment.body}</p>
      </div>
    </div>
  );
}

function Thread({
  thread,
  excerpt,
  selected,
  canComment,
  branchRef,
  onSelect,
  onChanged,
}: {
  thread: CommentThread;
  /** The paragraph's current text, when it is still in the draft. */
  excerpt: string | null;
  selected: boolean;
  canComment: boolean;
  branchRef: BranchRef;
  onSelect: () => void;
  onChanged: (comment: Comment) => void;
}) {
  const { root, replies } = thread;
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  const keyFor = useIdempotencyKey();
  const resolved = root.status === "resolved";

  const reply = useMutation(async (body: string) => {
    // A reply shares its parent's paragraph and anchor version.
    const request: CreateCommentRequest = {
      anchor_revision_id: root.anchor_revision_id,
      block_id: root.block_id,
      parent_comment_id: root.id,
      body,
    };
    const created = await api.comments.create(branchRef, request, {
      idempotencyKey: keyFor(JSON.stringify(request)),
    });
    setText("");
    setReplying(false);
    onChanged(created);
  });

  const setStatus = useMutation(async (status: "open" | "resolved") => {
    const updated = await api.comments.setStatus(branchRef, root.id, status);
    onChanged(updated);
    toast.success(status === "resolved" ? "Comment resolved" : "Comment reopened");
  });

  function onReply(event: FormEvent) {
    event.preventDefault();
    if (text.trim() === "") return;
    void reply.mutate(text.trim());
  }

  const gone = root.anchor_status === "block_unresolved";
  const quoted = root.quote?.text ?? null;

  return (
    <li
      data-thread-id={root.id}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "rounded-lg border bg-card shadow-sheet transition-colors",
        selected && "border-brass ring-1 ring-brass",
        resolved && !selected && "opacity-80",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        disabled={gone}
        aria-label={gone ? "The paragraph this comment was on has been removed" : "Show this paragraph in the draft"}
        className="block w-full rounded-t-lg border-b bg-secondary/50 px-3.5 py-2.5 text-left enabled:hover:bg-secondary disabled:cursor-default"
      >
        <span className="flex flex-wrap items-center gap-1.5">
          {gone ? <StatusBadge tone="warning">Paragraph removed</StatusBadge> : null}
          {root.anchor_status === "passage_unresolved" ? <StatusBadge tone="warning">Passage changed</StatusBadge> : null}
          {resolved ? (
            <StatusBadge tone="success" icon={<Check aria-hidden />}>
              Resolved
            </StatusBadge>
          ) : null}
          {root.carried_from_comment_id ? <StatusBadge>Carried over by a merge</StatusBadge> : null}
        </span>
        <span
          className={cn(
            "mt-1 line-clamp-3 border-l-2 border-brass/60 pl-2.5 font-serif text-sm leading-relaxed text-muted-foreground",
            (gone || root.carried_from_comment_id || resolved || root.anchor_status !== "attached") && "mt-2",
          )}
        >
          {quoted ? `“${quoted}”` : gone ? "The paragraph is no longer in the draft." : excerpt || "(empty paragraph)"}
        </span>
      </button>

      <div className="space-y-3.5 px-3.5 py-3">
        <CommentBody comment={root} />
        {replies.map((item) => (
          <div key={item.id} className="flex gap-1.5 pl-1">
            <CornerDownRight className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <CommentBody comment={item} />
            </div>
          </div>
        ))}
        {resolved && root.resolved_by ? (
          <p className="text-xs text-muted-foreground">
            Resolved by {root.resolved_by.display_name}
            {root.resolved_at ? ` · ${formatDateTime(root.resolved_at)}` : ""}
          </p>
        ) : null}

        {replying ? (
          <form onSubmit={onReply} className="space-y-2">
            <Textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              rows={2}
              maxLength={MAX_BODY}
              autoFocus
              aria-label={`Reply to ${root.author.display_name}`}
              placeholder="Write a reply"
              className="bg-paper text-sm"
            />
            {reply.error ? <ErrorLine error={reply.error} /> : null}
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setReplying(false)} disabled={reply.pending}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={reply.pending || text.trim() === ""}>
                {reply.pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
                Reply
              </Button>
            </div>
          </form>
        ) : canComment ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button size="sm" variant="ghost" className="-ml-2" onClick={() => setReplying(true)}>
              Reply
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={setStatus.pending}
              onClick={() => void setStatus.mutate(resolved ? "open" : "resolved")}
            >
              {setStatus.pending ? (
                <Loader2 className="animate-spin" aria-hidden />
              ) : resolved ? (
                <RotateCcw aria-hidden />
              ) : (
                <Check aria-hidden />
              )}
              {resolved ? "Reopen" : "Resolve"}
            </Button>
          </div>
        ) : null}
        {setStatus.error ? <ErrorLine error={setStatus.error} /> : null}
      </div>
    </li>
  );
}

/** What a new comment will be attached to, worked out against the last saved version. */
interface Draft {
  blockId: string;
  excerpt: string;
  quote: CreateCommentRequest["quote"];
  /** Why the comment cannot be made, or a note about how it will be attached. */
  blocked: string | null;
  note: string | null;
}

function draftFor(anchor: BlockAnchor, headBlocks: Map<string, Block>, canSave: boolean): Draft {
  const head = headBlocks.get(anchor.blockId);
  const base = { blockId: anchor.blockId, excerpt: anchor.text, quote: null, note: null };
  if (!head) {
    return {
      ...base,
      blocked: canSave
        ? "This paragraph is not in a saved version yet. Save a version, then comment on it."
        : "This paragraph is not in a saved version yet. It can be commented on once an editor saves a version.",
    };
  }
  if (anchor.end === anchor.start) return { ...base, blocked: null };
  // Offsets are only meaningful against the saved text the comment is anchored to.
  if (blockText(head) !== anchor.text) {
    return {
      ...base,
      blocked: null,
      note: "This paragraph has changed since the last saved version, so the comment will be attached to the whole paragraph.",
    };
  }
  return {
    ...base,
    blocked: null,
    quote: {
      text: anchor.text.slice(anchor.start, anchor.end),
      start: anchor.start,
      end: anchor.end,
      prefix: anchor.text.slice(Math.max(0, anchor.start - CONTEXT), anchor.start),
      suffix: anchor.text.slice(anchor.end, anchor.end + CONTEXT),
    },
  };
}

/**
 * Comments on one branch (CM1–CM3). A comment is attached to a paragraph of the last saved
 * version, by its stable block ID. Selecting a thread marks its paragraph in the draft.
 */
export function CommentsPanel({
  branchRef,
  caseId,
  headRevisionId,
  canComment,
  canSave,
  getBlocks,
  anchor,
  composeRequest,
  onShowBlock,
  onMarks,
}: {
  branchRef: BranchRef;
  caseId: string;
  /** Comments are anchored to this version; it also changes when a version is saved or restored. */
  headRevisionId: string;
  canComment: boolean;
  canSave: boolean;
  /** The draft's current paragraphs, for the excerpt shown with a comment. */
  getBlocks: () => Block[];
  /** The paragraph last clicked in the draft. */
  anchor: BlockAnchor | null;
  /** Increments when "Comment" is pressed above the draft. */
  composeRequest: number;
  onShowBlock: (blockId: string) => void;
  onMarks: (counts: Record<string, number>, active: string | null) => void;
}) {
  const { documentId, branchId } = branchRef;
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<ThreadFilter>("open");
  const [selected, setSelected] = useState<string | null>(null);
  /** The paragraph a new comment is being written on. */
  const [composing, setComposing] = useState<BlockAnchor | null>(null);
  const [body, setBody] = useState("");
  const keyFor = useIdempotencyKey();
  const listRef = useRef<HTMLOListElement>(null);

  const head = useAsync(
    (signal) => api.documents.revision(caseId, documentId, headRevisionId, { signal }),
    [caseId, documentId, headRevisionId],
  );
  const headBlocks = useMemo(
    () => new Map((head.data?.content ?? []).map((block) => [block.block_id, block])),
    [head.data],
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const { items } = await api.comments.list({ caseId, documentId, branchId }, {}, signal ? { signal } : {});
        setComments(items);
        setLoadError(null);
      } catch (error) {
        if (signal?.aborted) return;
        // A background refresh that fails keeps what is on screen.
        setLoadError(error);
      }
    },
    [caseId, documentId, branchId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load(controller.signal);
    }, REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
    // A new saved version can change which comments are still attached.
  }, [load, headRevisionId]);

  const threads = useMemo(() => buildThreads(comments ?? []), [comments]);
  const visible = useMemo(() => filterThreads(threads, filter), [threads, filter]);
  const openCount = threads.filter((thread) => thread.root.status === "open").length;
  const removedCount = threads.filter((t) => t.root.status === "open" && t.root.anchor_status === "block_unresolved").length;
  // Worked out against the last saved version each time it is shown, so a version saved a
  // moment ago is taken into account.
  const draft = useMemo(
    () => (composing && head.status === "success" ? draftFor(composing, headBlocks, canSave) : null),
    [composing, head.status, headBlocks, canSave],
  );
  const activeBlock = composing?.blockId ?? threads.find((thread) => thread.root.id === selected)?.root.block_id ?? null;

  const counts = useMemo(() => openCountsByBlock(threads), [threads]);
  useEffect(() => onMarks(counts, activeBlock), [counts, activeBlock, onMarks]);

  // "Comment" above the draft: start a comment on the paragraph last clicked.
  const lastRequest = useRef(composeRequest);
  useEffect(() => {
    if (composeRequest === lastRequest.current) return;
    lastRequest.current = composeRequest;
    if (!anchor) return;
    setComposing(anchor);
    setBody("");
  }, [composeRequest, anchor]);

  const merge = useCallback((changed: Comment) => {
    setComments((list) => {
      const rest = (list ?? []).filter((item) => item.id !== changed.id);
      return [...rest, changed];
    });
  }, []);

  const create = useMutation(async (text: string) => {
    if (!draft) return;
    const request: CreateCommentRequest = {
      anchor_revision_id: headRevisionId,
      block_id: draft.blockId,
      ...(draft.quote ? { quote: draft.quote } : {}),
      body: text,
    };
    const created = await api.comments.create(branchRef, request, { idempotencyKey: keyFor(JSON.stringify(request)) });
    merge(created);
    setComposing(null);
    setBody("");
    setFilter((current) => (current === "resolved" ? "open" : current));
    setSelected(created.id);
    toast.success("Comment added");
  });
  const { reset: resetCreate } = create;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (body.trim() === "") return;
    void create.mutate(body.trim());
  }

  function select(thread: CommentThread) {
    setSelected(thread.root.id);
    setComposing(null);
    onShowBlock(thread.root.block_id);
  }

  // Clicking a paragraph that has comments brings its first thread into view.
  const anchorBlock = anchor?.blockId ?? null;
  useEffect(() => {
    if (!anchorBlock) return;
    const match = visible.find((thread) => thread.root.block_id === anchorBlock && thread.root.anchor_status !== "block_unresolved");
    if (!match) return;
    setSelected(match.root.id);
    listRef.current
      ?.querySelector(`[data-thread-id="${CSS.escape(match.root.id)}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    // Only when the reader moves to another paragraph.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorBlock]);

  const currentText = (blockId: string): string | null => {
    const block = getBlocks().find((item) => item.block_id === blockId);
    return block ? blockText(block) : null;
  };

  return (
    <section aria-label="Comments" id="comments">
      <div className="flex items-center justify-between gap-2">
        <h3 className="eyebrow flex items-center gap-2">
          Comments
          {openCount > 0 ? <StatusBadge tone="warning">{openCount} open</StatusBadge> : null}
        </h3>
        <Button
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label="Refresh comments"
          disabled={refreshing}
          onClick={() => {
            setRefreshing(true);
            void load().finally(() => setRefreshing(false));
          }}
        >
          <RotateCw className={cn("size-3.5", refreshing && "animate-spin")} aria-hidden />
        </Button>
      </div>

      <div role="group" aria-label="Show comments" className="mt-2.5 inline-flex rounded-md border bg-secondary/60 p-0.5">
        {FILTERS.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={filter === item.value}
            onClick={() => setFilter(item.value)}
            className={cn(
              "rounded px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
              filter === item.value && "bg-card text-foreground shadow-xs",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {removedCount > 0 ? (
        <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">
          {removedCount === 1 ? "1 open comment is" : `${removedCount} open comments are`} on a paragraph that has been
          removed. The quoted text is kept so the point is not lost.
        </p>
      ) : null}

      {composing && !draft ? (
        head.status === "error" ? (
          <div role="alert" className="mt-3 rounded-lg border border-destructive/25 bg-destructive-soft p-3.5 text-sm text-destructive">
            <p>The last saved version could not be checked, so a comment cannot be added yet.</p>
            <div className="mt-2.5 flex gap-2">
              <Button size="sm" variant="outline" onClick={head.refetch}>
                Try again
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setComposing(null)}>
                Close
              </Button>
            </div>
          </div>
        ) : (
          <div role="status" aria-label="Preparing comment" className="mt-3">
            <Skeleton className="h-28 w-full" />
          </div>
        )
      ) : null}
      {draft ? (
        <form onSubmit={onSubmit} className="mt-3 space-y-2.5 rounded-lg border border-brass bg-card p-3.5 shadow-sheet" aria-label="New comment">
          <p className="eyebrow">{draft.quote ? "Comment on this passage" : "Comment on this paragraph"}</p>
          <p className="line-clamp-3 border-l-2 border-brass/60 pl-2.5 font-serif text-sm leading-relaxed text-muted-foreground">
            {draft.quote ? `“${draft.quote.text}”` : draft.excerpt || "(empty paragraph)"}
          </p>
          {draft.blocked ? (
            <p role="status" className="rounded-md border border-warning/25 bg-warning-soft px-3 py-2 text-xs leading-relaxed text-warning">
              {draft.blocked}
            </p>
          ) : (
            <>
              {draft.note ? <p className="text-xs leading-relaxed text-muted-foreground">{draft.note}</p> : null}
              <Textarea
                value={body}
                onChange={(event) => setBody(event.target.value)}
                rows={3}
                maxLength={MAX_BODY}
                autoFocus
                aria-label="Comment"
                placeholder="Write a comment"
                className="bg-paper text-sm"
              />
            </>
          )}
          {create.error ? <ErrorLine error={create.error} /> : null}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={create.pending}
              onClick={() => {
                setComposing(null);
                resetCreate();
              }}
            >
              {draft.blocked ? "Close" : "Cancel"}
            </Button>
            {draft.blocked ? null : (
              <Button type="submit" size="sm" disabled={create.pending || body.trim() === ""}>
                {create.pending ? <Loader2 className="animate-spin" aria-hidden /> : <MessageSquarePlus aria-hidden />}
                Add comment
              </Button>
            )}
          </div>
        </form>
      ) : null}

      <div className="mt-3">
        {comments === null && !loadError ? (
          <div role="status" aria-label="Loading comments" className="space-y-2">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : comments === null ? (
          <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive-soft p-3.5 text-sm text-destructive">
            <p>Comments could not be loaded. {describeError(loadError).message}</p>
            <Button size="sm" variant="outline" className="mt-2.5" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        ) : visible.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3.5 py-5 text-center text-sm leading-relaxed text-muted-foreground">
            {threads.length === 0
              ? canComment
                ? "No comments on this branch yet. Click a paragraph in the draft, then Comment."
                : "No comments on this branch yet."
              : filter === "open"
                ? "No open comments. Resolved ones are under Resolved."
                : "No resolved comments."}
          </p>
        ) : (
          <ol ref={listRef} className="space-y-3">
            {visible.map((thread) => (
              <Thread
                key={thread.root.id}
                thread={thread}
                excerpt={currentText(thread.root.block_id)}
                selected={selected === thread.root.id}
                canComment={canComment}
                branchRef={branchRef}
                onSelect={() => select(thread)}
                onChanged={merge}
              />
            ))}
          </ol>
        )}
        {comments !== null && loadError ? (
          <p className="mt-2 text-xs text-muted-foreground">Comments could not be refreshed just now.</p>
        ) : null}
      </div>
    </section>
  );
}
