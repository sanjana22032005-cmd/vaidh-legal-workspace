import { createFileRoute, useRouter } from "@tanstack/react-router";
import { MembersScreen } from "@/features/members/MembersScreen";
import type { InvitationStatus } from "@/lib/api";
import { pageHead } from "@/lib/head";

const STATUSES: readonly string[] = ["pending", "accepted", "expired", "revoked"];

export const Route = createFileRoute("/_authenticated/cases/$caseId/members")({
  validateSearch: (search): { invitations?: InvitationStatus } => {
    const status = search["invitations"];
    return typeof status === "string" && STATUSES.includes(status) ? { invitations: status as InvitationStatus } : {};
  },
  head: () => pageHead("Members", "People with access to this case, their roles, and invitations."),
  component: Page,
});

function Page() {
  const { invitations } = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  return (
    <MembersScreen
      onTryInvitation={(token) => void router.navigate({ to: "/invite", search: { token } })}
      invitationStatus={invitations}
      onInvitationStatusChange={(status) => void navigate({ to: ".", search: status ? { invitations: status } : {}, replace: true })}
    />
  );
}
