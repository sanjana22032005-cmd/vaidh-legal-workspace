import { CircleDashed } from "lucide-react";

/** A route that exists and is reachable, whose screen is built in a later stage. */
export function StagePlaceholder({
  title,
  summary,
  stage,
  items,
}: {
  title: string;
  summary: string;
  stage: number;
  items: string[];
}) {
  return (
    <section className="mx-auto w-full max-w-3xl px-6 py-10">
      <div className="rounded-lg border border-dashed bg-paper/60 p-8">
        <p className="eyebrow flex items-center gap-2">
          <CircleDashed className="size-3.5" aria-hidden /> Planned for stage {stage}
        </p>
        <h2 className="mt-3 text-2xl font-semibold">{title}</h2>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">{summary}</p>
        <ul className="mt-6 grid gap-2 text-sm sm:grid-cols-2">
          {items.map((item) => (
            <li key={item} className="flex gap-2.5">
              <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-brass" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
