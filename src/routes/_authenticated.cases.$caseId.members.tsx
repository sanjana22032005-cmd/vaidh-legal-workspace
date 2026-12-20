import { createFileRoute } from "@tanstack/react-router";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/members")({
  head: () => pageHead("Members", "People with access to this case."),
  component: Page,
});

function Page() {
  return (
    <StagePlaceholder
      stage={7}
      title="Members and invitations"
      summary="Who has access to this case and in which role."
      items={[
        "Member list with roles",
        "Add a member or change a role",
        "Remove access, with confirmation",
        "Invitations for outside reviewers",
      ]}
    />
  );
}
