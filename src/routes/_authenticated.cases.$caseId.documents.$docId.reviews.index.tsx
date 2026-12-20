import { createFileRoute, redirect } from "@tanstack/react-router";

/** Reviews are listed for the whole case; this address opens that list filtered to one draft. */
export const Route = createFileRoute("/_authenticated/cases/$caseId/documents/$docId/reviews/")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/cases/$caseId/reviews", params: { caseId: params.caseId }, search: { doc: params.docId }, replace: true });
  },
});
