import { CircleDashed, Sparkles } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@/components/data/badges";
import { InlineNotice } from "@/components/feedback/InlineNotice";
import { ErrorState } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useCan, useCase } from "@/features/cases/CaseLayout";
import { api } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";

const MAX_PROMPT = 2000;

/** What the assistant is planned to do, in the words of the API contracts (AI1–AI12). None of it exists yet. */
const PLANNED: readonly { title: string; text: string }[] = [
  { title: "Rewrite a selected passage", text: "Select text in a draft, give an instruction such as “rewrite for clarity”, and receive a proposed wording." },
  { title: "Show where a suggestion comes from", text: "Each proposal lists the source passages it relied on, quoted from the case files." },
  { title: "Accept or reject, never automatic", text: "A proposal waits for a person. Accepting it creates a new saved version; rejecting it changes nothing." },
  { title: "Case context", text: "Short standing instructions for the case, such as house style, that every suggestion takes into account." },
];

/**
 * A placeholder. The AI endpoints (AI1–AI12) are not implemented in the backend, so this
 * screen sends nothing anywhere and produces no suggestion. It shows where the assistant
 * will live, which context it would use, and how a suggestion will be kept apart from the
 * document's own text.
 */
export function AssistantScreen() {
  const { detail } = useCase();
  const canUse = useCan("ai.use");
  const caseId = detail.id;
  const workspace = useAsync((signal) => api.workspace.get(caseId, undefined, { signal }), [caseId]);
  const [docId, setDocId] = useState<string | undefined>(undefined);
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");

  const drafts = workspace.status === "success" ? workspace.data.documents : [];
  const sources = workspace.status === "success" ? workspace.data.sources : [];
  const chosenDraft = drafts.find((draft) => draft.id === docId);

  const toggleSource = (id: string, on: boolean) =>
    setSourceIds((current) => (on ? [...new Set([...current, id])] : current.filter((value) => value !== id)));

  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-10">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-xl font-semibold">
            <Sparkles className="size-5 text-brass" aria-hidden /> AI assistant
          </h2>
          <p className="mt-1 max-w-prose text-sm leading-relaxed text-muted-foreground">
            Drafting help for this case. This page shows where the assistant will be and how it will work.
          </p>
        </div>
        <StatusBadge tone="warning" icon={<CircleDashed aria-hidden />}>
          Not available yet
        </StatusBadge>
      </div>

      <div role="status" className="mt-6 rounded-lg border border-dashed border-brass/50 bg-paper p-5">
        <p className="font-serif text-lg font-semibold">The assistant is not connected</p>
        <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-muted-foreground">
          No AI service is connected to Vaidh yet. Nothing you choose or type on this page is sent anywhere, and no
          suggestion will be produced. It will start working once the AI service is in place.
        </p>
        {!detail.ai_enabled ? (
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            AI assistance is also turned off for this case{detail.restricted ? " because it is restricted" : ""}. A partner
            controls that in the case settings.
          </p>
        ) : null}
        {!canUse ? (
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">Your role on this case does not include AI assistance.</p>
        ) : null}
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <section aria-labelledby="assistant-context" className="rounded-lg border bg-paper p-5 shadow-sheet">
          <h3 id="assistant-context" className="text-lg font-semibold">
            Context for this case
          </h3>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            What the assistant would work from. Choosing here only changes this page.
          </p>

          {workspace.status === "loading" ? (
            <div role="status" aria-label="Loading drafts and files" className="mt-4 space-y-3">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-5 w-1/2" />
            </div>
          ) : workspace.status === "error" ? (
            <ErrorState error={workspace.error} onRetry={workspace.refetch} title="Drafts and files could not be loaded" className="py-8" />
          ) : (
            <div className="mt-4 space-y-5">
              <div className="space-y-2">
                <Label htmlFor="assistant-draft">Draft to work on</Label>
                {drafts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    This case has no drafts yet. Create one from the{" "}
                    <AppLink dest={{ to: "case", caseId, tab: "workspace" }} className="underline underline-offset-4">
                      workspace
                    </AppLink>
                    .
                  </p>
                ) : (
                  <Select {...(docId ? { value: docId } : {})} onValueChange={setDocId}>
                    <SelectTrigger id="assistant-draft" className="w-full">
                      <SelectValue placeholder="Choose a draft" />
                    </SelectTrigger>
                    <SelectContent>
                      {drafts.map((draft) => (
                        <SelectItem key={draft.id} value={draft.id}>
                          {draft.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {chosenDraft ? (
                  <p className="text-xs text-muted-foreground">
                    In the working assistant you will select a passage inside{" "}
                    <AppLink dest={{ to: "document", caseId, docId: chosenDraft.id }} className="underline underline-offset-4">
                      {chosenDraft.title}
                    </AppLink>{" "}
                    and ask about that passage.
                  </p>
                ) : null}
              </div>

              <fieldset>
                <legend className="text-sm font-medium">Case files to draw on</legend>
                {sources.length === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">No source files have been uploaded to this case.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {sources.map((source) => {
                      const id = `assistant-source-${source.id}`;
                      return (
                        <li key={source.id} className="flex items-start gap-2.5">
                          <Checkbox
                            id={id}
                            className="mt-0.5"
                            checked={sourceIds.includes(source.id)}
                            onCheckedChange={(next) => toggleSource(source.id, next === true)}
                          />
                          <Label htmlFor={id} className="min-w-0 leading-snug font-normal">
                            {source.display_name}
                            <span className="block truncate text-xs text-muted-foreground">{source.folder_path || "No folder"}</span>
                          </Label>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <p className="mt-3 text-xs text-muted-foreground">
                  {sourceIds.length === 0 ? "No files chosen." : `${sourceIds.length} ${sourceIds.length === 1 ? "file" : "files"} chosen.`}
                </p>
              </fieldset>
            </div>
          )}
        </section>

        <section aria-labelledby="assistant-ask" className="rounded-lg border bg-paper p-5 shadow-sheet">
          <h3 id="assistant-ask" className="text-lg font-semibold">
            Ask the assistant
          </h3>
          <div className="mt-3 space-y-2">
            <Label htmlFor="assistant-prompt">Instruction</Label>
            <Textarea
              id="assistant-prompt"
              rows={5}
              maxLength={MAX_PROMPT}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="For example: rewrite the liability clause in plainer English."
              aria-describedby="assistant-prompt-help"
            />
            <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <p id="assistant-prompt-help">You can try the box, but there is nothing to send it to yet.</p>
              <span className="tabular-nums">
                {prompt.length} / {MAX_PROMPT}
              </span>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button disabled aria-describedby="assistant-send-help">
              <Sparkles aria-hidden /> Ask assistant
            </Button>
            <p id="assistant-send-help" className="text-xs text-muted-foreground">
              Unavailable until the AI service is connected.
            </p>
          </div>

          <div className="mt-6 border-t pt-5">
            <p className="eyebrow">How a suggestion will be shown</p>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              Illustration only. The wording below is an example written for this page; no AI produced it.
            </p>
            <div className="mt-3 grid gap-3">
              <figure className="rounded-md border bg-background p-3.5">
                <figcaption className="text-xs font-medium text-muted-foreground">Document text · part of the draft</figcaption>
                <p className="mt-1.5 font-serif text-sm leading-relaxed">
                  Either party may terminate this agreement by giving not less than thirty days' notice in writing to the other.
                </p>
              </figure>
              <figure className="rounded-md border-2 border-dashed border-brass/60 bg-warning-soft/40 p-3.5">
                <figcaption className="flex flex-wrap items-center gap-2 text-xs font-medium">
                  <StatusBadge tone="warning" icon={<Sparkles aria-hidden />}>
                    AI suggestion
                  </StatusBadge>
                  <span className="text-muted-foreground">Not part of the document until a person accepts it</span>
                </figcaption>
                <p className="mt-2 font-serif text-sm leading-relaxed italic">
                  Either party may end this agreement by giving the other at least thirty days' written notice.
                </p>
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  A suggestion will always sit in its own marked box like this one, beside the text it would replace, with
                  the sources it relied on. Accepting it will create a new saved version under your name; rejecting it will
                  leave the draft untouched.
                </p>
              </figure>
            </div>
          </div>
        </section>
      </div>

      <section aria-labelledby="assistant-planned" className="mt-6 rounded-lg border bg-paper p-5 shadow-sheet">
        <h3 id="assistant-planned" className="text-lg font-semibold">
          Planned, not yet available
        </h3>
        <ul className="mt-3 grid gap-4 sm:grid-cols-2">
          {PLANNED.map((item) => (
            <li key={item.title} className="flex gap-3">
              <CircleDashed className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0">
                <p className="text-sm font-medium">{item.title}</p>
                <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground">{item.text}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <InlineNotice kind="note" className="mt-6">
        AI suggestions will be drafting aids, not legal advice. Every suggestion will need to be read and approved by a
        lawyer before it is used, and Vaidh will never change a document on its own.
      </InlineNotice>
    </div>
  );
}
