import { createFileRoute } from "@tanstack/react-router";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute(
  "/_authenticated/cases/$caseId/documents/$docId/reviews/$reviewId",
)({
  head: () => pageHead("Review", "A review request for this draft."),
  component: Page,
});

function Page() {
  return (
    <StagePlaceholder
      stage={6}
      title="Review and merge"
      summary="Preview the combined text, resolve conflicts and record the partner's approval."
      items={[
        "Merge preview",
        "Conflicts grouped by clause, each resolved with a reason",
        "Partner approval tied to the exact text",
        "Warning when the drafts change after approval",
        "Merge, with confirmation",
      ]}
    />
  );
}
