import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import type { CaseRole, CaseStatus } from "@/lib/api";
import { caseRoleLabel, initials } from "@/lib/format";
import { cn } from "@/lib/utils";

type Tone = "neutral" | "outline" | "primary" | "success" | "warning" | "info" | "danger";

const TONE: Record<Tone, string> = {
  neutral: "border-border bg-secondary text-secondary-foreground",
  outline: "border-input bg-paper text-muted-foreground",
  primary: "border-primary/20 bg-accent text-accent-foreground",
  success: "border-success/25 bg-success-soft text-success",
  warning: "border-warning/25 bg-warning-soft text-warning",
  info: "border-info/25 bg-info-soft text-info",
  danger: "border-destructive/25 bg-destructive-soft text-destructive",
};

/** A small labelled marker. Meaning is always in the text, never in colour alone. */
export function StatusBadge({
  tone = "neutral",
  icon,
  children,
  className,
}: {
  tone?: Tone;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-5.5 items-center gap-1 whitespace-nowrap rounded-[5px] border px-2 text-xs leading-none font-medium [&_svg]:size-3 [&_svg]:shrink-0",
        TONE[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}

const ROLE_TONE: Record<CaseRole, Tone> = {
  partner: "primary",
  editor: "info",
  reviewer: "neutral",
};

/** The caller's role on a case, as the server reported it. */
export function RoleBadge({ role, label }: { role: CaseRole; label?: string }) {
  return (
    <StatusBadge tone={ROLE_TONE[role]}>
      {label ? <span className="font-normal opacity-80">{label}:</span> : null}
      {caseRoleLabel(role)}
    </StatusBadge>
  );
}

export function CaseStatusBadge({ status }: { status: CaseStatus }) {
  return status === "open" ? (
    <StatusBadge tone="success">Open</StatusBadge>
  ) : (
    <StatusBadge tone="neutral">Closed</StatusBadge>
  );
}

export function RestrictedBadge() {
  return (
    <StatusBadge tone="warning" icon={<Lock aria-hidden />}>
      Restricted
    </StatusBadge>
  );
}

export function UserAvatar({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-[0.6875rem] font-semibold tracking-wide text-primary-foreground",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}
