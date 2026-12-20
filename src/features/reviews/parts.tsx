import { AlertTriangle, ArrowRight, BadgeCheck, GitBranch, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { StatusBadge } from "@/components/data/badges";
import { Button } from "@/components/ui/button";
import type { Approval, ReviewState } from "@/lib/api";
import { cn } from "@/lib/utils";
import { STATE_TONE, describeProblem, mismatchLabel, stateLabel, type Recovery } from "./model";

export function ReviewStateBadge({ state }: { state: ReviewState }) {
  return <StatusBadge tone={STATE_TONE[state] ?? "neutral"}>{stateLabel(state)}</StatusBadge>;
}

const APPROVAL_LABEL: Record<Approval["status"], string> = {
  active: "Approved",
  superseded: "No longer valid",
  consumed: "Used for the merge",
  revoked: "Withdrawn",
};

/** An approval that is active but stale is shown as such, never as a plain "Approved". */
export function ApprovalStatusBadge({ approval }: { approval: Approval | null }) {
  if (!approval) return <StatusBadge tone="neutral">Not approved</StatusBadge>;
  if (approval.status === "active" && approval.stale) {
    return (
      <StatusBadge tone="warning" icon={<AlertTriangle aria-hidden />}>
        Approval out of date
      </StatusBadge>
    );
  }
  if (approval.status === "active" || approval.status === "consumed") {
    return (
      <StatusBadge tone="success" icon={<BadgeCheck aria-hidden />}>
        {APPROVAL_LABEL[approval.status]}
      </StatusBadge>
    );
  }
  return <StatusBadge tone="neutral">{APPROVAL_LABEL[approval.status] ?? approval.status}</StatusBadge>;
}

/** "source → target": the changes go from the first draft into the second. */
export function BranchPair({ source, target, className }: { source: string; target: string; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-1.5 font-mono text-xs", className)}>
      <GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="break-all">{source}</span>
      <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-label="into" />
      <span className="break-all">{target}</span>
    </span>
  );
}

/**
 * A refused review or merge call, in plain words, with the way out. Which recovery
 * buttons appear depends on the handlers the caller can offer.
 */
export function ProblemNotice({
  error,
  onReload,
  onNewPreview,
  actions,
  className,
}: {
  error: unknown;
  onReload?: (() => void) | undefined;
  onNewPreview?: (() => void) | undefined;
  /** Extra recovery links, keyed by the recovery they serve. */
  actions?: Partial<Record<Exclude<Recovery, null>, ReactNode>> | undefined;
  className?: string;
}) {
  const problem = describeProblem(error);
  const extra = problem.recovery ? actions?.[problem.recovery] : null;
  return (
    <div role="alert" className={cn("rounded-md border border-destructive/25 bg-destructive-soft px-4 py-3 text-sm", className)}>
      <div className="flex gap-2.5">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        <div className="min-w-0">
          <p className="font-medium text-destructive">{problem.title}</p>
          <p className="mt-1 text-foreground/90">{problem.message}</p>
          {problem.details.length > 0 ? (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-foreground/90">
              {problem.details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          ) : null}
          {(problem.recovery === "reload" && onReload) || (problem.recovery === "new_preview" && onNewPreview) || extra ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {problem.recovery === "reload" && onReload ? (
                <Button type="button" size="sm" variant="outline" onClick={onReload}>
                  <RotateCw aria-hidden /> Reload the review
                </Button>
              ) : null}
              {problem.recovery === "new_preview" && onNewPreview ? (
                <Button type="button" size="sm" variant="outline" onClick={onNewPreview}>
                  <RotateCw aria-hidden /> Prepare a new preview
                </Button>
              ) : null}
              {extra}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Why an active approval is out of date, in words. */
export function StaleReasons({ approval }: { approval: Approval }) {
  if (!approval.stale) return null;
  return (
    <ul className="list-disc space-y-0.5 pl-5">
      {approval.stale_mismatches.map((code) => (
        <li key={code}>{mismatchLabel(code)}</li>
      ))}
    </ul>
  );
}
