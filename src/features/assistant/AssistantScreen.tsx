import {
  AlertTriangle,
  Check,
  CircleDashed,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/data/badges";
import { InlineNotice } from "@/components/feedback/InlineNotice";
import { ErrorState } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useCan, useCase } from "@/features/cases/CaseLayout";
import {
  api,
  describeError,
  isApiError,
  type AiActionType,
  type AiDemoScenario,
  type AiTaskRequest,
  type Branch,
  type WorkingBlock,
} from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";

const MAX_PROMPT = 2000;

const WORKFLOW_LABELS: Record<AiActionType, string> = {
  rewrite: "Rewrite passage",
  summarize: "Summarize passage",
  explain: "Explain clause",
  draft: "Drafting assistance",
  suggest: "Context-aware suggestion",
  fix_grammar: "Fix grammar & spelling",
  improve_clarity: "Improve clarity",
  change_tone: "Change tone",
};

const DEMO_SCENARIOS: readonly AiDemoScenario[] = [
  "NORMAL",
  "DELAYED_RESULT",
  "DUPLICATE_RESULT",
  "CANCELLED",
  "RETRY_OLD_REPLY",
  "ACCESS_REMOVED",
  "CONTEXT_REMOVED",
  "FAILED",
];

function blockPlainText(block: WorkingBlock): string {
  return (block.runs ?? []).map((r) => r.text).join("");
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function statusTone(status: string): "success" | "warning" | "danger" | "info" | "neutral" {
  switch (status) {
    case "waiting_for_review":
    case "queued":
    case "running":
      return "warning";
    case "completed":
      return "success";
    case "failed":
      return "danger";
    case "cancelled":
      return "neutral";
    default:
      return "info";
  }
}

function failureBannerText(req: AiTaskRequest): string {
  if (req.failure_code === "ai_quota_exceeded") {
    return "Free-tier rate limit or quota reached. Please wait and retry — Vaidh never switches to paid billing automatically.";
  }
  if (req.failure_code === "ai_timeout") {
    return "The AI provider timed out before responding. Your draft was not changed.";
  }
  if (req.failure_code === "ai_not_configured" || req.failure_code === "ai_auth_failed") {
    return "The Gemini API key is missing or rejected on the backend. Check server configuration.";
  }
  return req.failure_message || "The AI request failed. Your draft was not changed.";
}

export function AssistantScreen() {
  const { detail } = useCase();
  const canUse = useCan("ai.use");
  const caseId = detail.id;

  const workspace = useAsync((signal) => api.workspace.get(caseId, undefined, { signal }), [caseId]);
  const aiStatus = useAsync((signal) => api.ai.status(caseId, { signal }), [caseId]);
  const contextItems = useAsync(
    (signal) => (canUse ? api.ai.listContextItems(caseId, { signal }) : Promise.resolve({ items: [] })),
    [caseId, canUse],
  );
  const requests = useAsync(
    (signal) => (canUse ? api.ai.listRequests(caseId, undefined, { signal }) : Promise.resolve({ items: [] })),
    [caseId, canUse],
  );

  const [docId, setDocId] = useState<string>("");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranchId] = useState<string>("");
  const [blocks, setBlocks] = useState<WorkingBlock[]>([]);
  const [blockId, setBlockId] = useState<string>("");
  const [loadingBlocks, setLoadingBlocks] = useState(false);

  const [actionType, setActionType] = useState<AiActionType>("rewrite");
  const [demoScenario, setDemoScenario] = useState<AiDemoScenario>("NORMAL");
  const [selectedContextIds, setSelectedContextIds] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [newCtxTitle, setNewCtxTitle] = useState("");
  const [newCtxBody, setNewCtxBody] = useState("");
  const [newCtxKind, setNewCtxKind] = useState<"instruction" | "fact">("instruction");
  const [addingCtx, setAddingCtx] = useState(false);

  const drafts = workspace.status === "success" ? workspace.data.documents : [];
  const chosenBlock = useMemo(() => blocks.find((b) => b.block_id === blockId) ?? null, [blocks, blockId]);
  const chosenText = chosenBlock ? blockPlainText(chosenBlock) : "";

  const statusData = aiStatus.status === "success" ? aiStatus.data : null;
  const isDemo = statusData?.provider === "demo";
  const providerReady = statusData ? statusData.configured : false;
  const aiAllowed = detail.ai_enabled && !detail.restricted && canUse && providerReady;

  useEffect(() => {
    if (!docId) {
      setBranches([]);
      setBranchId("");
      setBlocks([]);
      setBlockId("");
      return;
    }
    let cancelled = false;
    api.documents
      .get(caseId, docId)
      .then((d) => {
        if (cancelled) return;
        setBranches(d.branches);
        const def = d.branches.find((b) => b.is_default) ?? d.branches[0];
        setBranchId(def ? def.id : "");
      })
      .catch(() => {
        if (!cancelled) {
          setBranches([]);
          setBranchId("");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [caseId, docId]);

  useEffect(() => {
    if (!docId || !branchId) {
      setBlocks([]);
      setBlockId("");
      return;
    }
    let cancelled = false;
    setLoadingBlocks(true);
    api.branches
      .workingCopy({ caseId, documentId: docId, branchId })
      .then((wc) => {
        if (cancelled) return;
        const nonEmpty = wc.blocks.filter((b) => blockPlainText(b).trim().length > 0);
        setBlocks(nonEmpty);
        setBlockId(nonEmpty[0]?.block_id ?? "");
      })
      .catch(() => {
        if (!cancelled) {
          setBlocks([]);
          setBlockId("");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingBlocks(false);
      });
    return () => {
      cancelled = true;
    };
  }, [caseId, docId, branchId]);

  const toggleCtx = (id: string, on: boolean) =>
    setSelectedContextIds((cur) => (on ? [...new Set([...cur, id])] : cur.filter((x) => x !== id)));

  const handleSubmit = async () => {
    if (!docId || !branchId || !chosenBlock || !chosenText.trim() || !prompt.trim()) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const textHash = await sha256Hex(chosenText);
      const req = await api.ai.createRequest(
        { caseId, documentId: docId, branchId },
        {
          selection: {
            block_id: chosenBlock.block_id,
            start: 0,
            end: chosenText.length,
            text_hash: textHash,
          },
          instruction: prompt.trim(),
          action_type: actionType,
          context_item_ids: selectedContextIds,
          demo_scenario: isDemo && statusData?.demo_mode ? demoScenario : null,
        },
        { idempotencyKey: crypto.randomUUID() },
      );
      if (req.status === "failed") {
        setSubmitError(failureBannerText(req));
        toast.error(failureBannerText(req));
      } else {
        toast.success(
          req.status === "waiting_for_review"
            ? "Suggestion ready for review."
            : "AI request queued.",
        );
        setPrompt("");
      }
      requests.refetch();
    } catch (err) {
      const msg =
        isApiError(err) && (err.code as string) === "ai_quota_exceeded"
          ? "Free-tier quota or rate limit reached. Try again later."
          : describeError(err).message;
      setSubmitError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const runAction = async (id: string, fn: () => Promise<unknown>, okMsg: string) => {
    setBusyId(id);
    try {
      await fn();
      toast.success(okMsg);
      requests.refetch();
      if (docId && branchId) {
        const wc = await api.branches.workingCopy({ caseId, documentId: docId, branchId });
        setBlocks(wc.blocks.filter((b) => blockPlainText(b).trim().length > 0));
      }
    } catch (err) {
      toast.error(describeError(err).message);
      requests.refetch();
    } finally {
      setBusyId(null);
    }
  };

  const handleAddContext = async () => {
    if (!newCtxTitle.trim() || !newCtxBody.trim()) return;
    setAddingCtx(true);
    try {
      await api.ai.createContextItem(caseId, {
        kind: newCtxKind,
        title: newCtxTitle.trim(),
        body: newCtxBody.trim(),
      });
      setNewCtxTitle("");
      setNewCtxBody("");
      toast.success("Case context item added.");
      contextItems.refetch();
    } catch (err) {
      toast.error(describeError(err).message);
    } finally {
      setAddingCtx(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[88rem] px-4 py-6 sm:px-6 lg:py-8 [&>*]:max-w-6xl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 page-title">
            <Sparkles className="size-5 text-brass" aria-hidden /> AI assistant
          </h2>
          <p className="lede mt-1">
            Review every suggestion before applying it. Accepting creates a new saved version under your name.
          </p>
        </div>
        {statusData ? (
          <StatusBadge
            tone={statusData.configured ? (isDemo ? "info" : "success") : "warning"}
            icon={statusData.configured ? <Sparkles aria-hidden /> : <CircleDashed aria-hidden />}
          >
            {isDemo
              ? "DemoProvider · local"
              : statusData.configured
                ? `Gemini · ${statusData.model ?? "configured"}`
                : "Gemini · key missing"}
          </StatusBadge>
        ) : null}
      </div>

      {statusData?.free_tier_privacy_notice ? (
        <InlineNotice kind="problem" className="mt-5">
          {statusData.free_tier_privacy_notice}
        </InlineNotice>
      ) : null}

      {!detail.ai_enabled || detail.restricted ? (
        <InlineNotice kind="problem" className="mt-5">
          AI assistance is turned off for this case{detail.restricted ? " because it is restricted" : ""}. A partner
          controls this in case settings.
        </InlineNotice>
      ) : null}

      {!canUse ? (
        <InlineNotice kind="note" className="mt-5">
          Your role on this case does not include AI assistance.
        </InlineNotice>
      ) : null}

      {statusData && !statusData.configured ? (
        <InlineNotice kind="problem" className="mt-5">
          Gemini is selected on the backend, but <code>GEMINI_API_KEY</code> is not configured.
        </InlineNotice>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        {/* Left column: target selection & case context */}
        <div className="space-y-6">
          <section aria-labelledby="assistant-context" className="panel p-5">
            <h3 id="assistant-context" className="text-lg font-semibold">
              Passage to assist with
            </h3>
            {workspace.status === "loading" ? (
              <div className="mt-4 space-y-3">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            ) : workspace.status === "error" ? (
              <ErrorState
                error={workspace.error}
                onRetry={workspace.refetch}
                title="Drafts could not be loaded"
                className="py-6"
              />
            ) : (
              <div className="mt-4 space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="assistant-draft">Draft</Label>
                  {drafts.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      No drafts yet. Create one from the{" "}
                      <AppLink dest={{ to: "case", caseId, tab: "workspace" }} className="underline underline-offset-4">
                        workspace
                      </AppLink>
                      .
                    </p>
                  ) : (
                    <Select value={docId} onValueChange={setDocId}>
                      <SelectTrigger id="assistant-draft">
                        <SelectValue placeholder="Choose a draft" />
                      </SelectTrigger>
                      <SelectContent>
                        {drafts.map((d) => (
                          <SelectItem key={d.id} value={d.id}>
                            {d.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>

                {branches.length > 0 ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="assistant-branch">Branch</Label>
                    <Select value={branchId} onValueChange={setBranchId}>
                      <SelectTrigger id="assistant-branch">
                        <SelectValue placeholder="Choose a branch" />
                      </SelectTrigger>
                      <SelectContent>
                        {branches.map((b) => (
                          <SelectItem key={b.id} value={b.id}>
                            {b.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}

                {docId && branchId ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="assistant-block">Paragraph / Clause</Label>
                    {loadingBlocks ? (
                      <Skeleton className="h-9 w-full" />
                    ) : blocks.length === 0 ? (
                      <p className="text-sm text-muted-foreground">This branch has no non-empty passages yet.</p>
                    ) : (
                      <Select value={blockId} onValueChange={setBlockId}>
                        <SelectTrigger id="assistant-block">
                          <SelectValue placeholder="Choose a passage" />
                        </SelectTrigger>
                        <SelectContent>
                          {blocks.map((b) => {
                            const txt = blockPlainText(b);
                            return (
                              <SelectItem key={b.block_id} value={b.block_id}>
                                {txt.length > 70 ? `${txt.slice(0, 67)}…` : txt}
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                    )}
                    {chosenText ? (
                      <blockquote className="mt-2 rounded-md border bg-background p-3 font-serif text-sm leading-relaxed">
                        {chosenText}
                      </blockquote>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </section>

          {canUse ? (
            <section aria-labelledby="assistant-ctx-items" className="panel p-5">
              <h3 id="assistant-ctx-items" className="text-lg font-semibold">
                Case instructions & facts
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Included only when checked. Editing or removing an item marks in-flight proposals as stale.
              </p>
              {contextItems.status === "success" && contextItems.data.items.length > 0 ? (
                <ul className="mt-3 space-y-2">
                  {contextItems.data.items.map((item) => {
                    const id = `ctx-item-${item.id}`;
                    return (
                      <li key={item.id} className="flex items-start justify-between gap-2 rounded-md border p-2.5">
                        <div className="flex min-w-0 items-start gap-2">
                          <Checkbox
                            id={id}
                            checked={selectedContextIds.includes(item.id)}
                            onCheckedChange={(v) => toggleCtx(item.id, v === true)}
                          />
                          <Label htmlFor={id} className="min-w-0 font-normal leading-snug">
                            <span className="font-medium">{item.title}</span>{" "}
                            <span className="text-xs text-muted-foreground">({item.kind} · v{item.version})</span>
                            <span className="block text-xs text-muted-foreground">{item.body}</span>
                          </Label>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Remove ${item.title}`}
                          onClick={() =>
                            void api.ai
                              .deleteContextItem(caseId, item.id)
                              .then(() => {
                                toggleCtx(item.id, false);
                                contextItems.refetch();
                                toast.success("Context item removed.");
                              })
                              .catch((e) => toast.error(describeError(e).message))
                          }
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="mt-3 text-sm text-muted-foreground">No case context items yet.</p>
              )}

              <div className="mt-4 space-y-2 border-t pt-4">
                <div className="flex gap-2">
                  <Select value={newCtxKind} onValueChange={(v) => setNewCtxKind(v as "instruction" | "fact")}>
                    <SelectTrigger className="w-36" aria-label="Context kind">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="instruction">Instruction</SelectItem>
                      <SelectItem value="fact">Fact</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    placeholder="Short title"
                    value={newCtxTitle}
                    onChange={(e) => setNewCtxTitle(e.target.value)}
                  />
                </div>
                <Textarea
                  rows={2}
                  placeholder="Instruction or verified case fact..."
                  value={newCtxBody}
                  onChange={(e) => setNewCtxBody(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={addingCtx || !newCtxTitle.trim() || !newCtxBody.trim()}
                  onClick={() => void handleAddContext()}
                >
                  <Plus className="size-4" aria-hidden /> Add context item
                </Button>
              </div>
            </section>
          ) : null}
        </div>

        {/* Right column: request form & review queue */}
        <div className="space-y-6">
          <section aria-labelledby="assistant-ask" className="panel p-5">
            <h3 id="assistant-ask" className="text-lg font-semibold">
              Ask the assistant
            </h3>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="assistant-workflow">Workflow</Label>
                <Select value={actionType} onValueChange={(v) => setActionType(v as AiActionType)}>
                  <SelectTrigger id="assistant-workflow">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(WORKFLOW_LABELS) as AiActionType[]).map((key) => (
                      <SelectItem key={key} value={key}>
                        {WORKFLOW_LABELS[key]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {isDemo && statusData?.demo_mode ? (
                <div className="space-y-1.5">
                  <Label htmlFor="assistant-scenario">Demo scenario</Label>
                  <Select value={demoScenario} onValueChange={(v) => setDemoScenario(v as AiDemoScenario)}>
                    <SelectTrigger id="assistant-scenario">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {DEMO_SCENARIOS.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </div>

            <div className="mt-4 space-y-2">
              <Label htmlFor="assistant-prompt">Instruction</Label>
              <Textarea
                id="assistant-prompt"
                rows={4}
                maxLength={MAX_PROMPT}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="For example: rewrite this clause in plainer English without changing the liability cap."
              />
              <div className="flex justify-end text-xs text-muted-foreground tabular-nums">
                {prompt.length} / {MAX_PROMPT}
              </div>
            </div>

            {submitError ? (
              <div role="alert" className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                {submitError}
              </div>
            ) : null}

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button
                disabled={!aiAllowed || !chosenBlock || !prompt.trim() || submitting}
                onClick={() => void handleSubmit()}
              >
                {submitting ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                ) : (
                  <Sparkles aria-hidden />
                )}
                Ask assistant
              </Button>
              {!chosenBlock && aiAllowed ? (
                <span className="text-xs text-muted-foreground">Select a draft and passage first.</span>
              ) : null}
            </div>
          </section>

          <section aria-labelledby="assistant-requests" className="panel p-5">
            <h3 id="assistant-requests" className="text-lg font-semibold">
              Requests & suggestions
            </h3>
            {requests.status === "loading" ? (
              <div className="mt-4 space-y-3">
                <Skeleton className="h-20 w-full" />
              </div>
            ) : requests.status === "error" ? (
              <ErrorState
                error={requests.error}
                onRetry={requests.refetch}
                title="Requests could not be loaded"
                className="py-6"
              />
            ) : requests.data.items.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">No AI requests on this case yet.</p>
            ) : (
              <ul className="mt-4 space-y-4">
                {requests.data.items.map((req) => {
                  const busy = busyId === req.id;
                  const prop = req.proposal;
                  return (
                    <li key={req.id} className="rounded-lg border bg-paper p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge tone={statusTone(req.status)}>{req.status.replace(/_/g, " ")}</StatusBadge>
                          <span className="text-xs font-medium text-muted-foreground">
                            {WORKFLOW_LABELS[req.action_type] ?? req.action_type} · {req.provider_key}
                            {req.attempt_no > 1 ? ` · attempt ${req.attempt_no}` : ""}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {req.status === "running" && isDemo && statusData?.demo_mode ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void runAction(
                                  req.id,
                                  () => api.ai.demoControl(caseId, req.id, "release"),
                                  "Delayed reply released.",
                                )
                              }
                            >
                              Release reply
                            </Button>
                          ) : null}
                          {["queued", "running", "waiting_for_review"].includes(req.status) ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void runAction(
                                  req.id,
                                  () => api.ai.cancelRequest(caseId, req.id),
                                  "Request cancelled.",
                                )
                              }
                            >
                              Cancel
                            </Button>
                          ) : null}
                          {req.status === "failed" ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void runAction(
                                  req.id,
                                  () =>
                                    api.ai.retryRequest(caseId, req.id, {
                                      idempotencyKey: crypto.randomUUID(),
                                    }),
                                  "Retried request.",
                                )
                              }
                            >
                              <RotateCcw className="size-3.5" aria-hidden /> Retry
                            </Button>
                          ) : null}
                        </div>
                      </div>

                      <p className="mt-2 text-xs text-muted-foreground">{req.instruction}</p>

                      {req.status === "failed" ? (
                        <div role="alert" className="mt-3 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                          <span>{failureBannerText(req)}</span>
                        </div>
                      ) : null}

                      {prop ? (
                        <div className="mt-3 space-y-3">
                          <figure className="rounded-md border bg-background p-3">
                            <figcaption className="text-xs font-medium text-muted-foreground">
                              Original passage
                            </figcaption>
                            <p className="mt-1 font-serif text-sm">{req.selection_text}</p>
                          </figure>
                          <figure className="rounded-md border-2 border-dashed border-brass/60 bg-warning-soft/40 p-3">
                            <figcaption className="flex flex-wrap items-center gap-2 text-xs font-medium">
                              <StatusBadge
                                tone={
                                  prop.proposal_status === "accepted"
                                    ? "success"
                                    : prop.proposal_status === "stale"
                                      ? "danger"
                                      : "warning"
                                }
                              >
                                {prop.proposal_status?.replace(/_/g, " ") ?? "suggestion"}
                              </StatusBadge>
                              {prop.stale_reason ? (
                                <span className="text-destructive">
                                  Stale: {prop.stale_reason.replace(/_/g, " ")}
                                </span>
                              ) : (
                                <span className="text-muted-foreground">
                                  Not applied until you accept it
                                </span>
                              )}
                              {prop.delivery_count > 1 ? (
                                <span className="text-muted-foreground">
                                  · {prop.delivery_count} deliveries (deduplicated)
                                </span>
                              ) : null}
                            </figcaption>
                            <p className="mt-2 font-serif text-sm italic">{prop.proposed_text}</p>
                          </figure>

                          {prop.proposal_status === "pending_review" ? (
                            <div className="flex flex-wrap gap-2">
                              <Button
                                size="sm"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(
                                    req.id,
                                    () =>
                                      api.ai.acceptProposal(
                                        caseId,
                                        req.id,
                                        { change_note: `Accepted AI ${req.action_type}` },
                                        { idempotencyKey: crypto.randomUUID() },
                                      ),
                                    "Suggestion accepted and saved as a new version.",
                                  )
                                }
                              >
                                <Check className="size-4" aria-hidden /> Accept & save version
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(
                                    req.id,
                                    () => api.ai.rejectProposal(caseId, req.id, {}),
                                    "Suggestion rejected.",
                                  )
                                }
                              >
                                <X className="size-4" aria-hidden /> Reject
                              </Button>
                            </div>
                          ) : prop.proposal_status === "stale" ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void runAction(
                                  req.id,
                                  () => api.ai.rejectProposal(caseId, req.id, { reason: "Dismissed stale proposal" }),
                                  "Stale suggestion dismissed.",
                                )
                              }
                            >
                              Dismiss stale suggestion
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>

      <InlineNotice kind="note" className="mt-6">
        AI suggestions are drafting aids, not legal advice. Every suggestion must be reviewed and explicitly accepted by a
        lawyer — Vaidh never alters a draft automatically.
      </InlineNotice>
    </div>
  );
}
