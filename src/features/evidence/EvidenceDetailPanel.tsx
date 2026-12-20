import { BadgeCheck, FileSearch, PencilLine, Undo2 } from "lucide-react";
import type { ReactNode } from "react";
import { AppLink } from "@/components/nav/AppLink";
import { Button, buttonVariants } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ApprovalBadge, KindBadge, QualifierBadge, ReviewBadge } from "./badges";
import { FIELD_STATUS_LABEL, correctionChain, fieldLabel, formatValue, type EvidenceRow } from "./model";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t pt-5">
      <h3 className="eyebrow">{title}</h3>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Facts({ items }: { items: [label: string, value: ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Everything known about one evidence entry: the value, where it was read, who changed it
 * and whether a partner approved it. The link into the source file uses the locator the
 * server stored (file version and passage number); nothing is searched for or approximated.
 */
export function EvidenceDetailPanel({
  caseId,
  row,
  rows,
  sourceName,
  canCorrect,
  canApprove,
  onClose,
  onSelect,
  onCorrect,
  onApprove,
  onRevoke,
}: {
  caseId: string;
  /** null closes the panel. */
  row: EvidenceRow | null;
  rows: EvidenceRow[];
  sourceName: (row: EvidenceRow) => string;
  canCorrect: boolean;
  canApprove: boolean;
  onClose: () => void;
  onSelect: (entryId: string) => void;
  onCorrect: (row: EvidenceRow) => void;
  onApprove: (row: EvidenceRow) => void;
  onRevoke: (row: EvidenceRow) => void;
}) {
  const entry = row?.entry ?? null;
  const chain = row ? correctionChain(rows, row.entry.id) : [];
  const original = chain[0] ?? null;
  const latest = chain.at(-1) ?? null;
  const source = entry?.source ?? null;

  return (
    <Sheet open={row !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-xl">
        {row && entry ? (
          <>
            <SheetHeader className="border-b bg-paper px-6 py-5">
              <p className="eyebrow">{fieldLabel(entry.field_key)}</p>
              <SheetTitle className={cn("font-serif text-3xl leading-tight font-semibold break-words", row.supersededBy && "line-through decoration-1")}>
                {formatValue(entry.value)}
              </SheetTitle>
              <SheetDescription className="sr-only">Details of this evidence entry</SheetDescription>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <KindBadge entry={entry} />
                {entry.qualifier ? <QualifierBadge qualifier={entry.qualifier} /> : null}
                <ReviewBadge row={row} />
                <ApprovalBadge entry={entry} />
              </div>
              {canCorrect || canApprove ? (
                <div className="mt-4 flex flex-wrap gap-2">
                  {canCorrect ? (
                    <Button size="sm" variant="outline" onClick={() => onCorrect(row)}>
                      <PencilLine aria-hidden /> Correct value
                    </Button>
                  ) : null}
                  {canApprove && entry.approval ? (
                    <Button size="sm" variant="outline" onClick={() => onRevoke(row)}>
                      <Undo2 aria-hidden /> Withdraw approval
                    </Button>
                  ) : null}
                  {canApprove && !entry.approval ? (
                    <Button size="sm" onClick={() => onApprove(row)}>
                      <BadgeCheck aria-hidden /> Approve value
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {!canApprove ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  {canCorrect
                    ? "Only a partner on this case can approve a value or withdraw an approval."
                    : "Your role on this case can read evidence. Corrections need an editor or partner; approvals need a partner."}
                </p>
              ) : null}
            </SheetHeader>

            <div className="space-y-5 px-6 py-5">
              {row.attention.length > 0 ? (
                <div className="rounded-md border border-warning/25 bg-warning-soft px-3.5 py-3 text-sm text-warning">
                  <p className="font-medium">Needs attention</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    {row.attention.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <section>
                <h3 className="eyebrow">Value</h3>
                <div className="mt-3">
                  <Facts
                    items={[
                      ["Field", `${fieldLabel(entry.field_key)} (${FIELD_STATUS_LABEL[row.fieldStatus].toLowerCase()} across current entries)`],
                      ["This entry", formatValue(entry.value)],
                      ["As recorded", entry.display_text],
                      ["Qualifier", <QualifierBadge key="q" qualifier={entry.qualifier} />],
                      ...(original && original.entry.id !== entry.id
                        ? ([["Original value", `${formatValue(original.entry.value)} (${original.entry.kind === "extracted" ? "extracted" : "entered by hand"})`]] as [string, ReactNode][])
                        : []),
                      ...(latest && latest.entry.id !== entry.id
                        ? ([["Current corrected value", formatValue(latest.entry.value)]] as [string, ReactNode][])
                        : []),
                    ]}
                  />
                </div>
              </section>

              <Section title="Source">
                {source ? (
                  <>
                    <Facts
                      items={[
                        ["Document", sourceName(row)],
                        ["File version", `Version ${source.revision_no}${source.label ? ` · ${source.label}` : ""}`],
                        ["Page", source.page ?? "Not paged"],
                        ["Passage number", source.block_ordinal ?? "None: the clause is absent"],
                        ["Position in passage", source.quote_start !== null && source.quote_end !== null ? `Characters ${source.quote_start} to ${source.quote_end}` : "None"],
                      ]}
                    />
                    {source.quote ? (
                      <blockquote className="doc-text mt-3 rounded-md border-l-2 border-brass bg-secondary/40 px-4 py-3 break-words">
                        “{source.quote}”
                      </blockquote>
                    ) : (
                      <p className="mt-3 rounded-md border bg-secondary/40 px-4 py-3 text-sm text-muted-foreground">
                        The extractor found no clause for this field in the file, so there is no passage to quote.
                      </p>
                    )}
                    <AppLink
                      dest={{
                        to: "source",
                        caseId,
                        fileId: source.source_file_id,
                        view: "text",
                        ...(source.block_ordinal !== null ? { block: source.block_ordinal } : {}),
                      }}
                      className={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-3")}
                    >
                      <FileSearch aria-hidden /> {source.block_ordinal !== null ? "Open the passage in the file" : "Open the file"}
                    </AppLink>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    A correction has no source file. It rests on the lawyer's note below.
                  </p>
                )}
              </Section>

              <Section title={entry.kind === "extracted" ? "Extraction" : "Correction"}>
                <Facts
                  items={[
                    ["How", entry.kind === "extracted" ? "Read from the file by fixed rules" : "Entered by a lawyer"],
                    [entry.kind === "extracted" ? "Run by" : "Entered by", entry.created_by.display_name],
                    ["When", formatDateTime(entry.created_at)],
                    ...(entry.note ? ([["Reason", entry.note]] as [string, ReactNode][]) : []),
                  ]}
                />
              </Section>

              <Section title="Correction history">
                {chain.length <= 1 ? (
                  <p className="text-sm text-muted-foreground">
                    {entry.kind === "extracted" ? "This value has not been corrected." : "This correction stands on its own; it replaces no earlier entry."}
                  </p>
                ) : (
                  <ol className="space-y-2">
                    {chain.map((step, index) => (
                      <li key={step.entry.id}>
                        <button
                          type="button"
                          onClick={() => onSelect(step.entry.id)}
                          aria-current={step.entry.id === entry.id ? "true" : undefined}
                          className={cn(
                            "w-full rounded-md border px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-secondary/60",
                            step.entry.id === entry.id && "border-primary/40 bg-accent/40",
                          )}
                        >
                          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                            <span className={cn("font-serif text-base", step.supersededBy && "line-through decoration-1")}>{formatValue(step.entry.value)}</span>
                            <span className="text-xs text-muted-foreground">{formatDateTime(step.entry.created_at)}</span>
                          </span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {index === 0 && step.entry.kind === "extracted" ? "Extracted" : "Corrected"} · {step.entry.created_by.display_name}
                            {step.entry.note ? ` · ${step.entry.note}` : ""}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </Section>

              <Section title="Approval">
                {entry.approval ? (
                  <Facts
                    items={[
                      ["Status", "Approved"],
                      ["Approved value", formatValue(entry.value)],
                      ["Approver", entry.approval.approved_by.display_name],
                      ["Approved", formatDateTime(entry.approval.approved_at)],
                    ]}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">No partner approval is in force for this entry.</p>
                )}
                <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                  Earlier approvals and withdrawals of this entry are kept in the case's audit log.
                </p>
              </Section>
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
