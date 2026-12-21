import {
  AlertTriangle,
  Check,
  Copy,
  CornerDownLeft,
  Eye,
  Loader2,
  Pin,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/data/badges";
import { InlineNotice } from "@/components/feedback/InlineNotice";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  api,
  describeError,
  isApiError,
  type AiActionType,
  type AiTaskRequest,
  type BranchRef,
} from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { cn } from "@/lib/utils";
import type { BlockAnchor } from "./DocumentEditor";

const ACTIONS: { id: AiActionType; label: string; defaultInstruction: string }[] = [
  {
    id: "rewrite",
    label: "Rewrite",
    defaultInstruction:
      "Rewrite this passage in clear, professional legal language while preserving meaning.",
  },
  {
    id: "summarize",
    label: "Summarize",
    defaultInstruction: "Provide a concise, faithful summary of this passage.",
  },
  {
    id: "explain",
    label: "Explain",
    defaultInstruction:
      "Explain this clause in plain English, noting key obligations and conditions.",
  },
  {
    id: "draft",
    label: "Draft",
    defaultInstruction: "Draft a concise legal clause addressing the instruction below.",
  },
  {
    id: "suggest",
    label: "Suggest",
    defaultInstruction: "Suggest concrete improvements using the available case context.",
  },
  {
    id: "fix_grammar",
    label: "Fix Grammar",
    defaultInstruction: "Fix grammar, spelling, and punctuation without changing legal meaning.",
  },
  {
    id: "improve_clarity",
    label: "Improve Clarity",
    defaultInstruction:
      "Make this passage more concise and readable while keeping all obligations intact.",
  },
  {
    id: "change_tone",
    label: "Change Tone",
    defaultInstruction: "Adjust the tone of this passage while preserving exact legal meaning.",
  },
];

const TONES = ["Formal", "Concise", "Plain English", "Firm"] as const;

interface CapturedSelection {
  blockId: string;
  start: number;
  end: number;
  text: string;
  isRange: boolean;
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function captureFromAnchor(anchor: BlockAnchor | null): CapturedSelection | null {
  if (!anchor || anchor.text.trim().length === 0) return null;
  const hasRange = anchor.end > anchor.start;
  const start = hasRange ? anchor.start : 0;
  const end = hasRange ? anchor.end : anchor.text.length;
  const text = anchor.text.slice(start, end);
  if (text.trim().length === 0) return null;
  return {
    blockId: anchor.blockId,
    start,
    end,
    text,
    isRange: hasRange,
  };
}

function friendlyAiError(error: unknown): string {
  if (isApiError(error)) {
    if (error.code === "rate_limited") {
      return "Rate limit reached. Please wait a moment and try again.";
    }
    if (error.code === "ai_disabled") {
      return "AI assistance is disabled for this case.";
    }
    if (error.code === "proposal_stale") {
      return "The selected text changed since this suggestion was generated. Generate a fresh suggestion.";
    }
    if (error.code === "context_changed") {
      return "Case context changed since this suggestion was generated. Generate a fresh suggestion.";
    }
  }
  return describeError(error).message;
}

function friendlyFailureMessage(req: AiTaskRequest): string {
  switch (req.failure_code) {
    case "ai_quota_exceeded":
      return "Free-tier rate limit or quota reached. Wait and retry — Vaidh never switches to paid billing automatically.";
    case "ai_timeout":
      return "The AI provider timed out before responding. Your draft was not changed.";
    case "ai_not_configured":
    case "ai_auth_failed":
      return "Gemini credentials are missing or rejected on the backend. Check server configuration.";
    case "ai_model_unavailable":
      return "Configured Gemini model is unavailable for this account.";
    default:
      return req.failure_message || "The AI request failed. Your draft was not changed.";
  }
}

export function EditorAiPanel({
  branchRef,
  branchName,
  headVersion,
  anchor,
  getBlocks,
  canUse,
  editable,
  aiEnabled,
  restricted,
  captureRequest,
  onClose,
  onShowBlock,
  beforeAccept,
  onAccepted,
  onInsertAtCursor,
}: {
  branchRef: BranchRef;
  branchName: string;
  headVersion: number;
  anchor: BlockAnchor | null;
  getBlocks: () => { block_id: string; runs: { text: string }[] }[];
  canUse: boolean;
  editable: boolean;
  aiEnabled: boolean;
  restricted: boolean;
  /** Incremented when the user clicks "AI Assistant" in the toolbar to capture current selection. */
  captureRequest: number;
  onClose: () => void;
  onShowBlock: (blockId: string) => void;
  beforeAccept: () => Promise<void>;
  onAccepted: () => Promise<void>;
  onInsertAtCursor: (text: string) => boolean;
}) {
  const { caseId, documentId, branchId } = branchRef;
  const aiStatus = useAsync((signal) => api.ai.status(caseId, { signal }), [caseId]);
  const contextItems = useAsync(
    (signal) =>
      canUse ? api.ai.listContextItems(caseId, { signal }) : Promise.resolve({ items: [] }),
    [caseId, canUse],
  );

  const [captured, setCaptured] = useState<CapturedSelection | null>(() =>
    captureFromAnchor(anchor),
  );
  const [action, setAction] = useState<AiActionType>("rewrite");
  const [tone, setTone] = useState<(typeof TONES)[number]>("Formal");
  const [instruction, setInstruction] = useState("");
  const [selectedContextIds, setSelectedContextIds] = useState<string[]>([]);
  const [generating, setGenerating] = useState(false);
  const [busyAction, setBusyAction] = useState<"accept" | "reject" | "retry" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [latestRequest, setLatestRequest] = useState<AiTaskRequest | null>(null);
  const [showPreview, setShowPreview] = useState(true);
  const [copied, setCopied] = useState(false);
  const proposalRef = useRef<HTMLDivElement>(null);

  const latestRequestId = latestRequest?.id ?? null;
  const latestProposalId = latestRequest?.proposal?.id ?? null;
  const latestRequestStatus = latestRequest?.status ?? null;

  // Scroll the newly generated proposal card into view so Original vs Suggested is immediately visible.
  useEffect(() => {
    if (!latestRequestId) return;
    proposalRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, [latestRequestId, latestProposalId, latestRequestStatus]);

  // Capture selection whenever the toolbar button is explicitly pressed.
  useEffect(() => {
    if (captureRequest === 0) return;
    const next = captureFromAnchor(anchor);
    if (next) {
      setCaptured(next);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureRequest]);

  // Also seed initial capture once if user selects a passage before clicking anything.
  useEffect(() => {
    if (captured || !anchor) return;
    const next = captureFromAnchor(anchor);
    if (next) setCaptured(next);
  }, [anchor, captured]);

  const statusData = aiStatus.status === "success" ? aiStatus.data : null;
  const providerConfigured = statusData?.configured ?? false;
  const isGemini = statusData?.provider === "gemini";
  const aiAllowed = canUse && editable && aiEnabled && !restricted && providerConfigured;
  const activeActionMeta = useMemo(
    () => ACTIONS.find((a) => a.id === action) ?? ACTIONS[0]!,
    [action],
  );

  function captureFullDocument(): CapturedSelection | null {
    const firstNonEmpty = getBlocks().find(
      (b) =>
        (b.runs ?? [])
          .map((r) => r.text)
          .join("")
          .trim().length > 0,
    );
    if (!firstNonEmpty) return null;
    const text = (firstNonEmpty.runs ?? []).map((r) => r.text).join("");
    return {
      blockId: firstNonEmpty.block_id,
      start: 0,
      end: text.length,
      text,
      isRange: false,
    };
  }

  function effectiveInstruction(): string {
    const trimmed = instruction.trim();
    const extraDocContext =
      !captured?.isRange && getBlocks().length > 1
        ? (() => {
            const full = getBlocks()
              .map((b) =>
                (b.runs ?? [])
                  .map((r) => r.text)
                  .join("")
                  .trim(),
              )
              .filter(Boolean)
              .join("\n");
            return full.length <= 4000 ? `\n\nDocument context:\n${full}` : "";
          })()
        : "";
    if (action === "change_tone") {
      const base = trimmed
        ? `Adjust the tone to ${tone}. ${trimmed}`
        : `Adjust the tone to ${tone} while preserving exact legal meaning, dates, parties, and monetary amounts.`;
      return (base + extraDocContext).slice(0, 2000);
    }
    return ((trimmed || activeActionMeta.defaultInstruction) + extraDocContext).slice(0, 2000);
  }

  async function runGenerate() {
    if (!captured || !aiAllowed || generating) return;
    setGenerating(true);
    setError(null);
    try {
      const textHash = await sha256Hex(captured.text);
      const created = await api.ai.createRequest(
        { caseId, documentId, branchId },
        {
          selection: {
            block_id: captured.blockId,
            start: captured.start,
            end: captured.end,
            text_hash: textHash,
          },
          instruction: effectiveInstruction(),
          action_type: action,
          context_item_ids: selectedContextIds,
        },
        { idempotencyKey: crypto.randomUUID() },
      );
      setLatestRequest(created);
      setShowPreview(true);
      if (created.status === "failed") {
        setError(friendlyFailureMessage(created));
      } else {
        toast.success("AI suggestion ready for review.");
      }
    } catch (err) {
      setError(friendlyAiError(err));
    } finally {
      setGenerating(false);
    }
  }

  async function handleAccept() {
    if (!latestRequest || !aiAllowed || busyAction) return;
    setBusyAction("accept");
    setError(null);
    try {
      await beforeAccept();
      const resp = await api.ai.acceptProposal(
        caseId,
        latestRequest.id,
        { change_note: `Accepted AI ${latestRequest.action_type} suggestion` },
        { idempotencyKey: crypto.randomUUID() },
      );
      setLatestRequest(resp.request);
      await onAccepted();
      toast.success(`Version ${resp.revision.revision_no} saved`, {
        description: "Accepted AI suggestion and synced to collaborators.",
      });
    } catch (err) {
      const msg = friendlyAiError(err);
      setError(msg);
      if (isApiError(err) && (err.code === "proposal_stale" || err.code === "context_changed")) {
        // Refresh request status so UI marks proposal stale.
        try {
          const fresh = await api.ai.getRequest(caseId, latestRequest.id);
          setLatestRequest(fresh);
        } catch {
          // ignore secondary fetch error
        }
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleReject() {
    if (!latestRequest || busyAction) return;
    setBusyAction("reject");
    setError(null);
    try {
      const updated = await api.ai.rejectProposal(caseId, latestRequest.id, {
        reason: "Rejected in document editor",
      });
      setLatestRequest(updated);
      toast.info("Suggestion rejected. Draft unchanged.");
    } catch (err) {
      setError(friendlyAiError(err));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRetry() {
    if (!latestRequest || !aiAllowed || busyAction) return;
    if (latestRequest.status === "failed") {
      setBusyAction("retry");
      setError(null);
      try {
        const retried = await api.ai.retryRequest(caseId, latestRequest.id, {
          idempotencyKey: crypto.randomUUID(),
        });
        setLatestRequest(retried);
        setShowPreview(true);
        if (retried.status === "failed") {
          setError(friendlyFailureMessage(retried));
        } else {
          toast.success("AI suggestion regenerated.");
        }
      } catch (err) {
        setError(friendlyAiError(err));
      } finally {
        setBusyAction(null);
      }
      return;
    }
    await runGenerate();
  }

  async function handleCopy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("Copied suggestion to clipboard.");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Could not access clipboard.");
    }
  }

  function handleInsert(text: string) {
    if (!editable) return;
    const ok = onInsertAtCursor(text);
    if (ok) {
      toast.success("Inserted at cursor", { description: "Use Undo (Ctrl+Z) to revert." });
    } else {
      toast.error("Place your cursor inside the draft before inserting.");
    }
  }

  const proposal = latestRequest?.proposal ?? null;
  const proposalStatus = proposal?.proposal_status ?? null;
  const isPending = proposalStatus === "pending_review";
  const isStale = proposalStatus === "stale";
  const proposedText = proposal?.proposed_text ?? "";

  return (
    <section
      aria-label="AI Assistant"
      className="panel overflow-hidden border-brass/30 bg-paper/70"
    >
      <div className="flex items-center justify-between gap-2 border-b bg-card px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="size-4 shrink-0 text-brass" aria-hidden />
          <h3 className="truncate text-sm font-semibold">AI Assistant</h3>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {statusData ? (
            <StatusBadge tone={providerConfigured ? (isGemini ? "success" : "info") : "warning"}>
              {isGemini ? "Gemini" : statusData.provider}
            </StatusBadge>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI Assistant"
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      </div>

      <div className="space-y-3.5 p-3.5">
        {restricted || !aiEnabled ? (
          <InlineNotice kind="problem">
            AI assistance is disabled for this case. No document text is sent to any provider.
          </InlineNotice>
        ) : !canUse || !editable ? (
          <InlineNotice kind="note">
            Your current role or draft state does not permit AI edits. You can still read the draft.
          </InlineNotice>
        ) : statusData && !providerConfigured ? (
          <InlineNotice kind="problem">
            The backend AI provider is not configured. Check GEMINI_API_KEY on the server.
          </InlineNotice>
        ) : null}

        {isGemini && statusData?.free_tier_privacy_notice ? (
          <p className="rounded-md border border-dashed border-input bg-background/70 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
            Free tier: use synthetic test documents only. Outputs are suggestions and never verified
            legal advice.
          </p>
        ) : null}

        {/* Selection anchor */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="eyebrow">
              {captured?.isRange ? "Selected text" : "Active paragraph"}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const next = captureFullDocument();
                  if (next) {
                    setCaptured(next);
                    setError(null);
                  } else {
                    toast.info("The draft has no text yet.");
                  }
                }}
                className="text-[11px] font-medium text-muted-foreground hover:text-primary hover:underline"
              >
                Use draft
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const next = captureFromAnchor(anchor);
                  if (next) {
                    setCaptured(next);
                    setError(null);
                  } else {
                    toast.info("Select text or click inside a non-empty paragraph first.");
                  }
                }}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
              >
                <Pin className="size-3" aria-hidden /> Capture
              </button>
            </div>
          </div>
          {captured ? (
            <button
              type="button"
              onClick={() => onShowBlock(captured.blockId)}
              className="block w-full rounded-md border bg-background px-2.5 py-2 text-left text-xs leading-relaxed text-foreground transition-colors hover:border-primary/40"
              title="Click to jump to this paragraph"
            >
              <span className="line-clamp-3">{captured.text}</span>
              <span className="mt-1 block font-mono text-[10px] text-muted-foreground">
                {branchName} · v{headVersion}
              </span>
            </button>
          ) : (
            <p className="rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">
              Select a passage or click inside a paragraph in the draft, then click Capture.
            </p>
          )}
        </div>

        {/* All 8 actions */}
        <div className="space-y-1.5">
          <span className="eyebrow">Action</span>
          <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="AI actions">
            {ACTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={!aiAllowed || generating}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setAction(item.id)}
                aria-pressed={action === item.id}
                className={cn(
                  "rounded-md border px-2 py-1.5 text-left text-xs font-medium transition-colors disabled:opacity-50",
                  action === item.id
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-foreground hover:bg-accent/60",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {action === "change_tone" ? (
          <div className="space-y-1">
            <Label htmlFor="editor-ai-tone" className="text-xs">
              Target tone
            </Label>
            <Select value={tone} onValueChange={(v) => setTone(v as (typeof TONES)[number])}>
              <SelectTrigger id="editor-ai-tone" className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TONES.map((t) => (
                  <SelectItem key={t} value={t} className="text-xs">
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        <div className="space-y-1">
          <Label htmlFor="editor-ai-instruction" className="text-xs">
            Instruction {action === "draft" ? "(recommended)" : "(optional)"}
          </Label>
          <Textarea
            id="editor-ai-instruction"
            rows={2}
            maxLength={2000}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            disabled={!aiAllowed || generating}
            placeholder={activeActionMeta.defaultInstruction}
            className="text-xs"
          />
        </div>

        {contextItems.status === "success" && contextItems.data.items.length > 0 ? (
          <div className="space-y-1.5">
            <span className="eyebrow">Case context</span>
            <ul className="max-h-24 space-y-1 overflow-y-auto rounded-md border bg-background p-2">
              {contextItems.data.items.map((item) => {
                const checked = selectedContextIds.includes(item.id);
                return (
                  <li key={item.id} className="flex items-start gap-2 text-xs">
                    <Checkbox
                      id={`eai-ctx-${item.id}`}
                      checked={checked}
                      disabled={!aiAllowed || generating}
                      onCheckedChange={(next) =>
                        setSelectedContextIds((ids) =>
                          next ? [...ids, item.id] : ids.filter((id) => id !== item.id),
                        )
                      }
                    />
                    <label
                      htmlFor={`eai-ctx-${item.id}`}
                      className="min-w-0 cursor-pointer leading-snug"
                    >
                      <span className="font-medium">{item.title}</span>
                      <span className="ml-1 text-[10px] text-muted-foreground">({item.kind})</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        <Button
          size="sm"
          className="w-full"
          disabled={!aiAllowed || !captured || generating}
          onClick={() => void runGenerate()}
        >
          {generating ? (
            <>
              <Loader2 className="animate-spin" aria-hidden /> Generating…
            </>
          ) : (
            <>
              <Sparkles aria-hidden /> {activeActionMeta.label} with {isGemini ? "Gemini" : "AI"}
            </>
          )}
        </Button>

        {error ? (
          <div
            role="alert"
            className="flex gap-2 rounded-md border border-destructive/25 bg-destructive-soft px-2.5 py-2 text-xs text-destructive"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <p>{error}</p>
          </div>
        ) : null}

        {/* Latest proposal comparison & controls */}
        {latestRequest ? (
          <div ref={proposalRef} className="space-y-2.5 rounded-md border bg-card p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold capitalize">
                {latestRequest.action_type.replace(/_/g, " ")}
              </span>
              <StatusBadge
                tone={
                  proposalStatus === "accepted"
                    ? "success"
                    : proposalStatus === "stale" || latestRequest.status === "failed"
                      ? "danger"
                      : proposalStatus === "rejected"
                        ? "neutral"
                        : "warning"
                }
              >
                {proposalStatus ?? latestRequest.status}
              </StatusBadge>
            </div>

            {isStale ? (
              <p className="rounded-md border border-destructive/25 bg-destructive-soft px-2 py-1.5 text-[11px] text-destructive">
                Stale suggestion ({proposal?.stale_reason?.replace(/_/g, " ") ?? "draft changed"}).
                Generate a fresh suggestion before accepting.
              </p>
            ) : null}

            {proposedText ? (
              <>
                {showPreview ? (
                  <div className="space-y-2 text-xs">
                    <div>
                      <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                        Original
                      </p>
                      <p className="mt-0.5 rounded-sm bg-muted/50 px-2 py-1.5 leading-relaxed text-muted-foreground line-through decoration-muted-foreground/40">
                        {latestRequest.selection_text}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-medium tracking-wide text-primary uppercase">
                        Suggested ({latestRequest.model_name ?? latestRequest.provider_key})
                      </p>
                      <p className="mt-0.5 whitespace-pre-wrap rounded-sm border border-primary/25 bg-primary/5 px-2 py-1.5 leading-relaxed text-foreground">
                        {proposedText}
                      </p>
                    </div>
                  </div>
                ) : null}

                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    disabled={!isPending || !aiAllowed || busyAction !== null}
                    onClick={() => void handleAccept()}
                  >
                    {busyAction === "accept" ? (
                      <Loader2 className="animate-spin" aria-hidden />
                    ) : (
                      <Check aria-hidden />
                    )}
                    Accept
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-xs"
                    disabled={!isPending || busyAction !== null}
                    onClick={() => void handleReject()}
                  >
                    <X aria-hidden /> Reject
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-xs"
                    disabled={!editable || busyAction !== null}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleInsert(proposedText)}
                    title="Insert at cursor (preserves Undo/Redo)"
                  >
                    <CornerDownLeft aria-hidden /> Insert
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => setShowPreview((p) => !p)}
                  >
                    <Eye aria-hidden /> {showPreview ? "Hide" : "Preview"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => void handleCopy(proposedText)}
                  >
                    {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                    {copied ? "Copied" : "Copy"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    disabled={!aiAllowed || busyAction !== null || generating}
                    onClick={() => void handleRetry()}
                  >
                    <RotateCcw aria-hidden /> Retry
                  </Button>
                </div>
              </>
            ) : latestRequest.status === "failed" ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-muted-foreground">
                  No change was made to the draft.
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-xs"
                  disabled={!aiAllowed || busyAction !== null}
                  onClick={() => void handleRetry()}
                >
                  <RotateCcw aria-hidden /> Retry
                </Button>
              </div>
            ) : null}

            <p className="text-[10px] text-muted-foreground">
              {proposalStatus === "accepted"
                ? "Applied as a saved version. Original remains in Version History."
                : "Original text stays unchanged until you click Accept."}
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
