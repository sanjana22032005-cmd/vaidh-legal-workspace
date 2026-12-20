import { cn } from "@/lib/utils";

export interface Segment<T extends string> {
  value: T;
  label: string;
  /** Shown after the label, such as the number of matching items. */
  count?: number;
}

/** A small set of mutually exclusive views or filters, shown side by side. */
export function SegmentedControl<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
}: {
  /** Names the group for assistive technology. */
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly Segment<T>[];
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn("inline-flex max-w-full gap-0.5 overflow-x-auto rounded-md border bg-secondary p-0.5", className)}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded px-3 text-sm whitespace-nowrap transition-colors",
              active ? "bg-paper font-medium text-foreground shadow-sheet" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
            {option.count !== undefined ? (
              <span className={cn("text-xs tabular-nums", active ? "text-muted-foreground" : "text-muted-foreground/80")}>
                {option.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
