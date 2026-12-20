import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { ReviewScreen } from "@/features/reviews/ReviewScreen";
import { pageHead } from "@/lib/head";
import type { ReviewTab } from "@/lib/nav";

const TABS: readonly string[] = ["changes", "merge", "activity"];

export const Route = createFileRoute("/_authenticated/cases/$caseId/documents/$docId/reviews/$reviewId")({
  validateSearch: (search): { tab?: ReviewTab; conflict?: string } => {
    const tab = search["tab"];
    const conflict = search["conflict"];
    return {
      ...(typeof tab === "string" && TABS.includes(tab) ? { tab: tab as ReviewTab } : {}),
      ...(typeof conflict === "string" && conflict !== "" ? { conflict } : {}),
    };
  },
  head: () => pageHead("Review", "A review request: changes, conflicts, approval and merge."),
  component: Page,
});

function Page() {
  const { docId, reviewId } = Route.useParams();
  const { tab, conflict } = Route.useSearch();
  const navigate = Route.useNavigate();
  const onTabChange = useCallback((next: ReviewTab) => void navigate({ to: ".", search: { tab: next }, replace: true }), [navigate]);
  const onConflictChange = useCallback((next: string) => void navigate({ to: ".", search: { tab: "merge", conflict: next }, replace: true }), [navigate]);
  return <ReviewScreen docId={docId} reviewId={reviewId} tab={tab ?? "changes"} conflictId={conflict} onTabChange={onTabChange} onConflictChange={onConflictChange} />;
}
