import { createFileRoute } from "@tanstack/react-router";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/documents/$docId/")({
  head: () => pageHead("Draft", "A draft in this case."),
  component: Page,
});

function Page() {
  return (
    <StagePlaceholder
      stage={3}
      title="Draft editor"
      summary="Write and revise the draft together with the rest of the team."
      items={[
        "Rich text editing with stable paragraphs",
        "Saved, unsaved and offline status",
        "Save a version",
        "Resolve edit conflicts",
        "Read-only view for reviewers",
      ]}
    />
  );
}
