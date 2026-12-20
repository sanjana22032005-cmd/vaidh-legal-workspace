import { createFileRoute } from "@tanstack/react-router";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { RequirePermission } from "@/features/cases/CaseLayout";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/audit")({
  head: () => pageHead("Audit", "The audit log for this case."),
  component: Page,
});

function Page() {
  return (
    <RequirePermission permission="audit.read">
      <StagePlaceholder
        stage={7}
        title="Audit log"
        summary="An append-only record of who did what on this case."
        items={[
          "Filter by action, outcome and person",
          "Filter by date range",
          "Denied attempts included",
        ]}
      />
    </RequirePermission>
  );
}
