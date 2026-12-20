import { createFileRoute } from "@tanstack/react-router";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/documents/$docId/history")({
  head: () => pageHead("Version history", "Versions of this draft."),
  component: Page,
});

function Page() {
  return (
    <StagePlaceholder
      stage={4}
      title="Version history"
      summary="Every saved version of this draft across its branches."
      items={[
        "Timeline across branches",
        "Compare two versions",
        "Restore an earlier version",
        "Export to DOCX",
      ]}
    />
  );
}
