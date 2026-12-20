import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ApprovalBadge, KindBadge, QualifierBadge, ReviewBadge } from "./badges";
import { fieldLabel, formatValue, isUnknown, type EvidenceRow } from "./model";

/** One row per evidence entry: what was found, where, and where it stands. */
export function EvidenceTable({
  rows,
  selectedId,
  onSelect,
  sourceLabel,
}: {
  rows: EvidenceRow[];
  selectedId: string | undefined;
  onSelect: (entryId: string) => void;
  sourceLabel: (row: EvidenceRow) => string;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border bg-paper shadow-sheet">
      <Table className="min-w-[58rem]">
        <TableHeader>
          <TableRow>
            <TableHead className="w-32">Field</TableHead>
            <TableHead className="min-w-40">Value</TableHead>
            <TableHead className="w-28">Qualifier</TableHead>
            <TableHead>Source and page</TableHead>
            <TableHead>Supporting text</TableHead>
            <TableHead className="w-36">Status</TableHead>
            <TableHead className="w-32">Approval</TableHead>
            <TableHead className="w-40">Last changed</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const { entry } = row;
            const selected = entry.id === selectedId;
            return (
              <TableRow
                key={entry.id}
                data-state={selected ? "selected" : undefined}
                className={cn("cursor-pointer align-top", row.supersededBy && "text-muted-foreground")}
                onClick={() => onSelect(entry.id)}
              >
                <TableCell className="font-medium">
                  <button
                    type="button"
                    className="text-left underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-hidden"
                    aria-label={`Open ${fieldLabel(entry.field_key)}: ${formatValue(entry.value)}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect(entry.id);
                    }}
                  >
                    {fieldLabel(entry.field_key)}
                  </button>
                </TableCell>
                <TableCell className={cn("font-serif text-base whitespace-normal", row.supersededBy && "line-through decoration-1", isUnknown(entry.value) && "italic")}>
                  {formatValue(entry.value)}
                </TableCell>
                <TableCell>
                  <QualifierBadge qualifier={entry.qualifier} />
                </TableCell>
                <TableCell className="max-w-52 whitespace-normal">
                  <span className="block">{sourceLabel(row)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {entry.source ? (entry.source.page !== null ? `Page ${entry.source.page}` : "Not paged") : "No file"}
                    {entry.source?.label ? <span className="text-warning"> · {entry.source.label}</span> : null}
                  </span>
                </TableCell>
                <TableCell className="max-w-64 whitespace-normal">
                  {entry.source?.quote ? (
                    <span className="line-clamp-2 text-sm">“{entry.source.quote}”</span>
                  ) : entry.note ? (
                    <span className="line-clamp-2 text-sm text-muted-foreground">Note: {entry.note}</span>
                  ) : entry.source ? (
                    <span className="text-sm text-muted-foreground">No passage: the clause is absent</span>
                  ) : (
                    "–"
                  )}
                </TableCell>
                <TableCell>
                  <span className="flex flex-col items-start gap-1.5">
                    <KindBadge entry={entry} />
                    <ReviewBadge row={row} />
                  </span>
                </TableCell>
                <TableCell>
                  <ApprovalBadge entry={entry} />
                </TableCell>
                <TableCell className="text-sm">
                  <span className="block">{formatDateTime(row.updatedAt)}</span>
                  <span className="block text-xs text-muted-foreground">{row.updatedBy}</span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
