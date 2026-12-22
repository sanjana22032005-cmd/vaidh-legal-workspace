import { AlertCircle, Info } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A message inside a form or panel. `problem` is announced; `note` is not. */
export function InlineNotice({
  kind = "problem",
  children,
  className,
}: {
  kind?: "problem" | "note" | "warning";
  children: ReactNode;
  className?: string;
}) {
  const problem = kind === "problem";
  const warning = kind === "warning";
  const Icon = problem || warning ? AlertCircle : Info;
  return (
    <div
      role={problem ? "alert" : "note"}
      className={cn(
        "flex gap-2.5 rounded-md border px-3.5 py-2.5 text-sm",
        problem
          ? "border-destructive/25 bg-destructive-soft text-destructive"
          : warning
            ? "border-amber-500/35 bg-amber-50 text-amber-950 dark:border-amber-400/30 dark:bg-amber-950/35 dark:text-amber-100"
            : "border-border bg-secondary/70 text-muted-foreground",
        className,
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 leading-relaxed">{children}</div>
    </div>
  );
}
