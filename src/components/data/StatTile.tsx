import { cn } from "@/lib/utils";

/**
 * A count with its label. With `onClick` it is a filter button and says whether it is on;
 * without, it is plain text.
 */
export function StatTile({
  label,
  value,
  hint,
  active = false,
  onClick,
  tone = "neutral",
}: {
  label: string;
  value: number | string;
  hint?: string;
  active?: boolean;
  onClick?: () => void;
  /** `attention` marks a count the reader is expected to act on when it is above zero. */
  tone?: "neutral" | "attention";
}) {
  const body = (
    <>
      <span className="block text-xs font-medium text-muted-foreground">{label}</span>
      <span
        className={cn(
          "mt-1 block font-serif text-2xl leading-none font-semibold tabular-nums",
          tone === "attention" && value !== 0 && "text-warning",
        )}
      >
        {value}
      </span>
      {hint ? <span className="mt-1.5 block text-xs leading-snug text-muted-foreground">{hint}</span> : null}
    </>
  );
  const frame = "panel flex min-w-0 flex-col justify-start px-3.5 py-3 text-left";
  if (!onClick) return <div className={frame}>{body}</div>;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        frame,
        "cursor-pointer transition-colors hover:border-primary/45",
        active && "border-primary bg-accent/50 shadow-[inset_0_-2px_0_var(--color-primary)]",
      )}
    >
      {body}
    </button>
  );
}
