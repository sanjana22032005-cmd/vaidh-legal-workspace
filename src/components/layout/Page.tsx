import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const WIDTH = {
  /** Forms and settings. */
  narrow: "max-w-3xl",
  /** Lists and registers. */
  default: "max-w-6xl",
  /** Tables and side-by-side work. */
  wide: "max-w-[88rem]",
} as const;

/** The body of every signed-in page: one set of widths and one padding. */
export function PageBody({
  width = "default",
  className,
  children,
  ...rest
}: {
  width?: keyof typeof WIDTH;
  className?: string;
  children: ReactNode;
  role?: string;
  "aria-label"?: string;
}) {
  return (
    <div className={cn("mx-auto w-full px-4 py-6 sm:px-6 lg:py-8", WIDTH[width], className)} {...rest}>
      {children}
    </div>
  );
}

/**
 * Title of a page inside a case (the case name is the h1), or of a section on a page.
 * `level="page"` is the larger of the two.
 */
export function SectionHeader({
  title,
  description,
  actions,
  badge,
  icon,
  level = "page",
  id,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** A status marker shown beside the title, such as "Read-only". */
  badge?: ReactNode;
  icon?: ReactNode;
  level?: "page" | "section";
  id?: string;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between", className)}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h2 id={id} className={cn("flex min-w-0 items-center gap-2", level === "page" ? "page-title" : "section-title")}>
            {icon}
            <span className="min-w-0 break-words">{title}</span>
          </h2>
          {badge}
        </div>
        {description ? <p className="lede mt-1">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
