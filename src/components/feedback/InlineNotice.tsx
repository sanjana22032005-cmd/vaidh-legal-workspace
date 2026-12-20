import { AlertCircle, Info } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A message inside a form or panel. `problem` is announced; `note` is not. */
export function InlineNotice({
  kind = "problem",
  children,
  className,
}: {
  kind?: "problem" | "note";
  children: ReactNode;
  className?: string;
}) {
  const problem = kind === "problem";
  const Icon = problem ? AlertCircle : Info;
  return (
    <div
      role={problem ? "alert" : "note"}
      className={cn(
        "flex gap-2.5 rounded-md border px-3.5 py-2.5 text-sm",
        problem ? "border-destructive/25 bg-destructive-soft text-destructive" : "border-border bg-secondary/70 text-muted-foreground",
        className,
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 leading-relaxed">{children}</div>
    </div>
  );
}
