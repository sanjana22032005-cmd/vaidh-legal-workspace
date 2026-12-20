import { createFileRoute } from "@tanstack/react-router";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/sources/$fileId")({
  head: () => pageHead("Source file", "A source file in this case."),
  component: Page,
});

function Page() {
  return (
    <StagePlaceholder
      stage={2}
      title="Source file viewer"
      summary="Read a source file in place, with its version history."
      items={[
        "PDF preview",
        "Text view for DOCX files",
        "Switch between versions",
        "Check references after a replacement",
      ]}
    />
  );
}
