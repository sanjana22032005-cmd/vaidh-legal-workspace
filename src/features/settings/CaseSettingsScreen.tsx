import { Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { CaseStatusBadge, RestrictedBadge, StatusBadge } from "@/components/data/badges";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { InlineNotice } from "@/components/feedback/InlineNotice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useSession } from "@/features/auth/session";
import { useCase } from "@/features/cases/CaseLayout";
import { api, describeError, hasCode, type UpdateCaseRequest } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useMutation } from "@/lib/hooks/useMutation";

const MAX_NAME = 300;

type Change =
  | { kind: "rename"; name: string }
  | { kind: "status"; status: "open" | "closed" }
  | { kind: "restricted"; restricted: boolean }
  | { kind: "ai"; ai_enabled: boolean };

function bodyOf(change: Change): UpdateCaseRequest {
  switch (change.kind) {
    case "rename":
      return { name: change.name };
    case "status":
      return { status: change.status };
    case "restricted":
      return { restricted: change.restricted };
    case "ai":
      return { ai_enabled: change.ai_enabled };
  }
}

function doneText(change: Change): string {
  switch (change.kind) {
    case "rename":
      return "The case was renamed.";
    case "status":
      return change.status === "closed" ? "The case is now closed." : "The case is open again.";
    case "restricted":
      return change.restricted ? "The case is now restricted. AI assistance was turned off." : "The case is no longer restricted.";
    case "ai":
      return change.ai_enabled ? "AI assistance is allowed on this case." : "AI assistance is turned off for this case.";
  }
}

function errorText(error: unknown): string {
  if (hasCode(error, "precondition_failed", "precondition_required")) {
    return "These settings were changed by someone else a moment ago. The page has been refreshed; check the values and try again.";
  }
  if (hasCode(error, "validation_error")) return "The server did not accept this change. AI assistance cannot be on while the case is restricted, and the name must be 1 to 300 characters.";
  if (hasCode(error, "permission_denied")) return "Only a partner on this case can change its settings.";
  return describeError(error).message;
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border bg-paper p-5 shadow-sheet">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/**
 * C4 · PATCH /cases/{case_id}. Each change is sent on its own with the ETag from C3 as
 * If-Match, so two partners cannot silently overwrite each other.
 */
export function CaseSettingsScreen() {
  const { detail, etag, refetch } = useCase();
  const { refresh } = useSession();
  const [name, setName] = useState(detail.name);
  const [confirm, setConfirm] = useState<Change | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => setName(detail.name), [detail.name]);

  const save = useMutation(async (change: Change) => {
    try {
      await api.cases.update(detail.id, bodyOf(change), { ifMatch: etag });
      setProblem(null);
      toast.success(doneText(change));
      // The sidebar lists cases by name from GET /auth/me.
      if (change.kind === "rename") await refresh();
      setConfirm(null);
      refetch();
    } catch (error) {
      setConfirm(null);
      const text = errorText(error);
      setProblem(text);
      // Reading the case again replaces this screen, so the message is also shown as a toast.
      toast.error(text);
      if (hasCode(error, "precondition_failed", "precondition_required")) refetch();
    }
  });

  const trimmed = name.trim();
  const nameInvalid = trimmed === "" || trimmed.length > MAX_NAME;
  const nameChanged = trimmed !== detail.name;

  function onRename(event: FormEvent) {
    event.preventDefault();
    if (nameInvalid || !nameChanged) return;
    void save.mutate({ kind: "rename", name: trimmed });
  }

  const confirmCopy = confirm ? confirmText(confirm, detail.name) : null;

  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-10">
      <h2 className="text-xl font-semibold">Case settings</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Last changed {formatDateTime(detail.updated_at)}. Reference <span className="font-mono">{detail.external_ref}</span> and the client name cannot be changed here.
      </p>
      {problem ? <InlineNotice className="mt-5">{problem}</InlineNotice> : null}

      <div className="mt-6 space-y-5">
        <Card title="Name">
          <form onSubmit={onRename} noValidate className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div className="space-y-2">
              <Label htmlFor="case-name">Case name</Label>
              <Input
                id="case-name"
                value={name}
                maxLength={MAX_NAME}
                onChange={(event) => setName(event.target.value)}
                aria-invalid={nameInvalid}
                aria-describedby={nameInvalid ? "case-name-error" : undefined}
              />
              {nameInvalid ? (
                <p id="case-name-error" className="text-xs text-destructive">
                  Enter a name for the case.
                </p>
              ) : null}
            </div>
            <Button type="submit" disabled={save.pending || nameInvalid || !nameChanged}>
              {save.pending ? <Loader2 className="animate-spin" aria-hidden /> : null} Save name
            </Button>
          </form>
        </Card>

        <Card title="Status">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <CaseStatusBadge status={detail.status} />
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                {detail.status === "open"
                  ? "Closing marks the case as closed for every member. A partner can reopen it."
                  : "This case is marked as closed. Reopening returns it to the open cases."}
              </p>
            </div>
            <Button
              variant="outline"
              disabled={save.pending}
              onClick={() => setConfirm({ kind: "status", status: detail.status === "open" ? "closed" : "open" })}
            >
              {detail.status === "open" ? "Close case" : "Reopen case"}
            </Button>
          </div>
        </Card>

        <Card title="Restricted case">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4">
            <div className="min-w-0">
              {detail.restricted ? <RestrictedBadge /> : <StatusBadge>Not restricted</StatusBadge>}
              <p id="restricted-help" className="mt-2 text-sm leading-relaxed text-muted-foreground">
                A restricted case is marked as such everywhere it appears, and AI assistance is always off for it. Access is
                still decided only by the members list.
              </p>
            </div>
            <Switch
              checked={detail.restricted}
              disabled={save.pending}
              aria-label="Restricted case"
              aria-describedby="restricted-help"
              onCheckedChange={(next) => setConfirm({ kind: "restricted", restricted: next })}
            />
          </div>
        </Card>

        <Card title="AI assistance">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4">
            <div className="min-w-0">
              <StatusBadge tone={detail.ai_enabled ? "info" : "neutral"}>{detail.ai_enabled ? "Allowed" : "Turned off"}</StatusBadge>
              <p id="ai-help" className="mt-2 text-sm leading-relaxed text-muted-foreground">
                Whether AI suggestions may be used on this case once the assistant is connected. The assistant itself is not
                available yet.
                {detail.restricted ? " This cannot be turned on while the case is restricted." : ""}
              </p>
            </div>
            <Switch
              checked={detail.ai_enabled}
              disabled={save.pending || detail.restricted}
              aria-label="Allow AI assistance"
              aria-describedby="ai-help"
              onCheckedChange={(next) => void save.mutate({ kind: "ai", ai_enabled: next })}
            />
          </div>
        </Card>
      </div>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => (open ? undefined : setConfirm(null))}
        title={confirmCopy?.title ?? ""}
        description={confirmCopy?.description ?? ""}
        confirmLabel={confirmCopy?.confirmLabel ?? "Confirm"}
        pending={save.pending}
        onConfirm={() => (confirm ? void save.mutate(confirm) : undefined)}
      />
    </div>
  );
}

function confirmText(change: Change, caseName: string): { title: string; description: string; confirmLabel: string } {
  if (change.kind === "status") {
    return change.status === "closed"
      ? { title: "Close this case?", description: `“${caseName}” will be marked as closed for every member. You can reopen it later.`, confirmLabel: "Close case" }
      : { title: "Reopen this case?", description: `“${caseName}” will be marked as open again for every member.`, confirmLabel: "Reopen case" };
  }
  if (change.kind === "restricted") {
    return change.restricted
      ? {
          title: "Restrict this case?",
          description: "The case will be marked as restricted, and AI assistance will be turned off for it at the same time.",
          confirmLabel: "Restrict case",
        }
      : {
          title: "Remove the restriction?",
          description: "The case will no longer be marked as restricted. AI assistance stays off until you turn it on.",
          confirmLabel: "Remove restriction",
        };
  }
  return { title: "Save this change?", description: "", confirmLabel: "Save" };
}
