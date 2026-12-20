import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { AuditScreen } from "@/features/audit/AuditScreen";
import { isDay, type AuditView } from "@/features/audit/model";
import { RequirePermission } from "@/features/cases/CaseLayout";
import { pageHead } from "@/lib/head";

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

export const Route = createFileRoute("/_authenticated/cases/$caseId/audit")({
  validateSearch: (search): AuditView => {
    const view: AuditView = {};
    for (const key of ["action", "outcome", "actor"] as const) {
      const value = text(search[key]);
      if (value) view[key] = value;
    }
    for (const key of ["from", "to"] as const) {
      const value = text(search[key]);
      if (isDay(value)) view[key] = value;
    }
    return view;
  },
  head: () => pageHead("Audit log", "The permanent record of activity on this case."),
  component: Page,
});

function Page() {
  const view = Route.useSearch();
  const navigate = Route.useNavigate();
  const onViewChange = useCallback((next: AuditView) => void navigate({ to: ".", search: next, replace: true }), [navigate]);
  return (
    <RequirePermission permission="audit.read">
      <AuditScreen view={view} onViewChange={onViewChange} />
    </RequirePermission>
  );
}
