import { AlertTriangle, BadgeCheck, CircleHelp } from "lucide-react";
import { StatusBadge } from "@/components/data/badges";
import type { EvidenceEntry, EvidenceQualifier } from "@/lib/api";
import { isUnknown, type EvidenceRow } from "./model";

/** Stated in the file, or only proposed by someone. A correction has neither. */
export function QualifierBadge({ qualifier }: { qualifier: EvidenceQualifier | null }) {
  if (qualifier === "proposed") return <StatusBadge tone="warning">Proposed</StatusBadge>;
  if (qualifier === "stated") return <StatusBadge tone="neutral">Stated</StatusBadge>;
  return <span className="text-xs text-muted-foreground">Not applicable</span>;
}

/** Read by the extractor, or entered by a lawyer. The two are never shown alike. */
export function KindBadge({ entry }: { entry: EvidenceEntry }) {
  return entry.kind === "correction" ? (
    <StatusBadge tone="info">Correction</StatusBadge>
  ) : (
    <StatusBadge tone="neutral">Extracted</StatusBadge>
  );
}

export function ReviewBadge({ row }: { row: EvidenceRow }) {
  if (row.supersededBy) return <StatusBadge tone="neutral">Replaced</StatusBadge>;
  if (isUnknown(row.entry.value)) {
    return (
      <StatusBadge tone="warning" icon={<CircleHelp aria-hidden />}>
        Unknown
      </StatusBadge>
    );
  }
  if (row.attention.length > 0) {
    return (
      <StatusBadge tone="warning" icon={<AlertTriangle aria-hidden />}>
        Needs attention
      </StatusBadge>
    );
  }
  return <StatusBadge tone="neutral">Current</StatusBadge>;
}

export function ApprovalBadge({ entry }: { entry: EvidenceEntry }) {
  return entry.approval ? (
    <StatusBadge tone="success" icon={<BadgeCheck aria-hidden />}>
      Approved
    </StatusBadge>
  ) : (
    <StatusBadge tone="neutral">Not approved</StatusBadge>
  );
}
