import { ArrowRight, Info } from "lucide-react";
import { StatusBadge } from "@/components/data/badges";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api, type ReferenceMapping } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";

function Passage({ ordinal, heading }: { ordinal: number; heading: string | null }) {
  return (
    <span className="flex items-baseline gap-2">
      <span className="font-mono text-xs text-muted-foreground">{ordinal}</span>
      <span>{heading ?? "Opening text"}</span>
    </span>
  );
}

function matchLabel(mapping: ReferenceMapping): string {
  const moved = mapping.from_ordinal !== mapping.to_ordinal ? ", moved" : "";
  if (mapping.match === "exact") return `Same wording${moved}`;
  if (mapping.match === "similar") {
    return `Similar wording (${Math.round(mapping.similarity * 100)}%)${moved}`;
  }
  return mapping.match;
}

function Verdict({ verdict }: { verdict: string }) {
  if (verdict === "valid") return <StatusBadge tone="success">Still valid</StatusBadge>;
  if (verdict === "needs_review") return <StatusBadge tone="warning">Needs review</StatusBadge>;
  return <StatusBadge>{verdict}</StatusBadge>;
}

/**
 * S6 · after a replacement, which references to the earlier version still hold.
 * Computed by the server on demand; nothing is stored.
 */
export function ReferenceCheckPanel({
  caseId,
  fileId,
  againstFileId,
}: {
  caseId: string;
  fileId: string;
  againstFileId: string;
}) {
  const check = useAsync(
    (signal) => api.sources.referenceCheck(caseId, fileId, againstFileId, { signal }),
    [caseId, fileId, againstFileId],
  );

  if (check.status === "loading") {
    return (
      <div className="overflow-hidden rounded-lg border bg-card">
        <ListSkeleton rows={3} />
      </div>
    );
  }
  if (check.status === "error") {
    return (
      <div className="rounded-lg border bg-card">
        <ErrorState
          error={check.error}
          onRetry={check.refetch}
          title="The comparison could not be loaded"
        />
      </div>
    );
  }

  const { from_file, to_file, mappings, unmatched_new, impact } = check.data;
  const needsReview = mappings.filter((m) => m.verdict === "needs_review").length;
  const valid = mappings.filter((m) => m.verdict === "valid").length;

  return (
    <div className="space-y-6">
      <p className="text-sm leading-relaxed text-muted-foreground">
        Passages of version {from_file.revision_no} matched against version {to_file.revision_no}. A
        passage that only moved keeps its references; one whose wording changed should be looked at
        again.
      </p>

      <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border bg-border text-center">
        {[
          ["Still valid", valid],
          ["Need review", needsReview],
          ["New passages", unmatched_new.length],
        ].map(([label, value]) => (
          <div key={label} className="bg-card px-3 py-4">
            <dd className="font-serif text-2xl font-semibold tabular-nums">{value}</dd>
            <dt className="mt-0.5 text-xs text-muted-foreground">{label}</dt>
          </div>
        ))}
      </dl>

      {impact.entries_to_review.length > 0 ? (
        <div className="flex gap-2.5 rounded-md border border-info/25 bg-info-soft px-3.5 py-3 text-sm text-info">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            {impact.entries_to_review.length === 1
              ? "1 evidence entry points"
              : `${impact.entries_to_review.length} evidence entries point`}{" "}
            at passages whose wording changed.{" "}
            <AppLink
              dest={{ to: "case", caseId, tab: "evidence" }}
              className="font-medium underline underline-offset-4"
            >
              Open evidence
            </AppLink>
          </p>
        </div>
      ) : null}

      {mappings.length === 0 ? (
        <div className="rounded-lg border bg-card">
          <EmptyState title="No passages could be matched">
            The two versions have no wording in common, so every reference to version{" "}
            {from_file.revision_no} should be reviewed.
          </EmptyState>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Version {from_file.revision_no}</TableHead>
                <TableHead className="w-8" />
                <TableHead>Version {to_file.revision_no}</TableHead>
                <TableHead>Wording</TableHead>
                <TableHead className="text-right">References</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {mappings.map((mapping) => (
                <TableRow key={`${mapping.from_ordinal}-${mapping.to_ordinal}`}>
                  <TableCell>
                    <Passage ordinal={mapping.from_ordinal} heading={mapping.from_heading} />
                  </TableCell>
                  <TableCell>
                    <ArrowRight className="size-3.5 text-muted-foreground" aria-label="maps to" />
                  </TableCell>
                  <TableCell>
                    <Passage ordinal={mapping.to_ordinal} heading={mapping.to_heading} />
                  </TableCell>
                  <TableCell className="text-muted-foreground">{matchLabel(mapping)}</TableCell>
                  <TableCell className="text-right">
                    <Verdict verdict={mapping.verdict} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {unmatched_new.length > 0 ? (
        <section aria-labelledby="new-passages">
          <h3 id="new-passages" className="eyebrow">
            New in version {to_file.revision_no}
          </h3>
          <ul className="mt-2.5 divide-y overflow-hidden rounded-lg border bg-card text-sm">
            {unmatched_new.map((item) => (
              <li key={item.ordinal} className="px-4 py-3">
                <AppLink
                  dest={{ to: "source", caseId, fileId, view: "text", block: item.ordinal }}
                  className="hover:text-primary"
                >
                  <Passage ordinal={item.ordinal} heading={item.heading} />
                </AppLink>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
