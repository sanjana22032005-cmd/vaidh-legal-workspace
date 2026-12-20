import { createFileRoute } from "@tanstack/react-router";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/documents/$docId/reviews/")({
  head: () => pageHead("Reviews", "Review requests for this draft."),
  component: Page,
});

function Page() {
  return (
    <StagePlaceholder
      stage={6}
      title="Review requests"
      summary="Requests to bring changes from one branch of the draft into another."
      items={["List of review requests", "Open a new review request"]}
    />
  );
}
