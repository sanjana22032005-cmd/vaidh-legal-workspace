import { createFileRoute, useRouter } from "@tanstack/react-router";
import { InviteScreen } from "@/features/invitations/InviteScreen";
import { pageHead } from "@/lib/head";

// Invitation links have the form /invite?token=… The token is read from the URL and
// sent to POST /invitations/redeem (I4); it is never stored, and leaving this page
// replaces the address so the token does not stay in the browser history.
export const Route = createFileRoute("/invite")({
  validateSearch: (search): { token?: string } => {
    const token = search["token"];
    return typeof token === "string" && token !== "" ? { token } : {};
  },
  head: () => ({
    meta: [
      ...pageHead("Invitation", "Accept an invitation to a case on Vaidh.").meta,
      { name: "robots", content: "noindex" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: InvitePage,
});

function InvitePage() {
  const { token } = Route.useSearch();
  const router = useRouter();
  return (
    <InviteScreen
      token={token}
      onOpenCase={(caseId) => void router.navigate({ to: "/cases/$caseId/workspace", params: { caseId }, replace: true })}
      onOpenCases={() => void router.navigate({ to: "/dashboard", replace: true })}
    />
  );
}
