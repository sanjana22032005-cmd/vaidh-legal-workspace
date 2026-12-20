import { createFileRoute } from "@tanstack/react-router";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/evidence")({
  head: () => pageHead("Evidence", "Extracted evidence values and their sources."),
  component: Page,
});

function Page() {
  return (
    <StagePlaceholder
      stage={5}
      title="Evidence"
      summary="Values extracted from the source files, each traced back to the passage it came from."
      items={[
        "Single values, conflicts and unknowns shown distinctly",
        "Links into the source file",
        "Corrections with a mandatory note",
        "Partner approval of a specific value",
      ]}
    />
  );
}
