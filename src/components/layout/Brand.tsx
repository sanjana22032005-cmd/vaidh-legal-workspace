import { cn } from "@/lib/utils";

/** The mark. `inverse` is for dark green surfaces (the sidebar, the sign-in panel). */
export function BrandMark({ className, tone = "default" }: { className?: string; tone?: "default" | "inverse" }) {
  const inverse = tone === "inverse";
  return (
    <svg viewBox="0 0 64 64" aria-hidden className={cn("size-8 shrink-0", className)}>
      <rect width="64" height="64" rx="12" className={inverse ? "fill-primary-foreground" : "fill-primary"} />
      <path d="M17 18h9l6.4 20.5L38.8 18H47L36 48h-8L17 18z" className={inverse ? "fill-primary" : "fill-primary-foreground"} />
      <rect x="17" y="51" width="30" height="2.5" rx="1.25" className="fill-brass" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("font-serif text-xl font-semibold tracking-tight", className)}>Vaidh</span>
  );
}
