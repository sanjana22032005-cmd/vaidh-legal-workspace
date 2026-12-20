import { createFileRoute } from "@tanstack/react-router";
import { MergeHistoryScreen } from "@/features/reviews/MergeHistoryScreen";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/merges")({
  head: () => pageHead("Merge history", "Completed merges in this case."),
  component: MergeHistoryScreen,
});
