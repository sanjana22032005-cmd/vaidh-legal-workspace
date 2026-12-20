import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { EvidenceScreen, type EvidenceView } from "@/features/evidence/EvidenceScreen";
import type { ApprovalFilter, EvidenceStatusFilter } from "@/features/evidence/model";
import { pageHead } from "@/lib/head";

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const STATUSES: readonly string[] = ["extracted", "correction", "current", "superseded", "attention"];
const APPROVALS: readonly string[] = ["approved", "pending"];

export const Route = createFileRoute("/_authenticated/cases/$caseId/evidence")({
  validateSearch: (search): EvidenceView => {
    const status = text(search["status"]);
    const approval = text(search["approval"]);
    const page = Number(search["page"]);
    const view: EvidenceView = {};
    for (const key of ["field", "source", "by", "from", "to", "q", "entry"] as const) {
      const value = text(search[key]);
      if (value) view[key] = value;
    }
    if (status && STATUSES.includes(status)) view.status = status as EvidenceStatusFilter;
    if (approval && APPROVALS.includes(approval)) view.approval = approval as ApprovalFilter;
    if (Number.isInteger(page) && page > 1) view.page = page;
    return view;
  },
  head: () => pageHead("Evidence", "Extracted evidence values, their sources, corrections and approvals."),
  component: Page,
});

function Page() {
  const view = Route.useSearch();
  const navigate = Route.useNavigate();
  const onViewChange = useCallback((next: EvidenceView) => void navigate({ to: ".", search: next, replace: true }), [navigate]);
  return <EvidenceScreen view={view} onViewChange={onViewChange} />;
}
