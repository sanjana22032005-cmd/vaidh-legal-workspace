import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { ReviewDashboard, type ReviewsView } from "@/features/reviews/ReviewDashboard";
import { REVIEW_STATES } from "@/features/reviews/model";
import type { ReviewRequest, ReviewState } from "@/lib/api";
import { pageHead } from "@/lib/head";

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

export const Route = createFileRoute("/_authenticated/cases/$caseId/reviews")({
  validateSearch: (search): ReviewsView => {
    const view: ReviewsView = {};
    const state = text(search["state"]);
    if (state && (REVIEW_STATES as readonly string[]).includes(state)) view.state = state as ReviewState;
    if (search["mine"] === true || search["mine"] === "true") view.mine = true;
    for (const key of ["doc", "branch", "by"] as const) {
      const value = text(search[key]);
      if (value) view[key] = value;
    }
    return view;
  },
  head: () => pageHead("Reviews", "Review requests, conflicts and partner approvals for this case."),
  component: Page,
});

function Page() {
  const { caseId } = Route.useParams();
  const view = Route.useSearch();
  const navigate = Route.useNavigate();
  const onViewChange = useCallback((next: ReviewsView) => void navigate({ to: ".", search: next, replace: true }), [navigate]);
  const onOpenReview = useCallback(
    (review: ReviewRequest) =>
      void navigate({
        to: "/cases/$caseId/documents/$docId/reviews/$reviewId",
        params: { caseId, docId: review.document_id, reviewId: review.id },
        search: {},
      }),
    [navigate, caseId],
  );
  return <ReviewDashboard view={view} onViewChange={onViewChange} onOpenReview={onOpenReview} />;
}
