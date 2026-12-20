import { createFileRoute } from "@tanstack/react-router";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { RequirePermission } from "@/features/cases/CaseLayout";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/settings")({
  head: () => pageHead("Settings", "Case settings."),
  component: Page,
});

function Page() {
  return (
    <RequirePermission permission="members.manage">
      <StagePlaceholder
        stage={7}
        title="Case settings"
        summary="Rename or close the case, and control restriction and AI assistance."
        items={[
          "Rename and close",
          "Restricted case, with confirmation",
          "AI assistance on or off",
          "Case context for AI suggestions",
        ]}
      />
    </RequirePermission>
  );
}
