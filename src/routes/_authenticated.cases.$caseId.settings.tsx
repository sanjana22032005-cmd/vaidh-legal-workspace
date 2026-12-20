import { createFileRoute } from "@tanstack/react-router";
import { RequirePermission } from "@/features/cases/CaseLayout";
import { CaseSettingsScreen } from "@/features/settings/CaseSettingsScreen";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/settings")({
  head: () => pageHead("Case settings", "Rename or close the case, and control restriction and AI assistance."),
  component: Page,
});

function Page() {
  return (
    <RequirePermission permission="members.manage">
      <CaseSettingsScreen />
    </RequirePermission>
  );
}
