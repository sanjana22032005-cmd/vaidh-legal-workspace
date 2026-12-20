import { createFileRoute } from "@tanstack/react-router";
import { MailOpen } from "lucide-react";
import { EmptyState } from "@/components/feedback/states";
import { StagePlaceholder } from "@/components/feedback/StagePlaceholder";
import { BrandMark, Wordmark } from "@/components/layout/Brand";
import { pageHead } from "@/lib/head";

// Invitation links have the form /invite?token=… The token is read from the URL and
// sent to POST /invitations/redeem (I4); it is never stored.
export const Route = createFileRoute("/invite")({
  validateSearch: (search): { token?: string } => {
    const token = search["token"];
    return typeof token === "string" && token !== "" ? { token } : {};
  },
  head: () => ({
    meta: [
      ...pageHead("Invitation", "Accept an invitation to a case on Vaidh.").meta,
      { name: "robots", content: "noindex" },
    ],
  }),
  component: InvitePage,
});

function InvitePage() {
  const { token } = Route.useSearch();
  return (
    <div className="min-h-screen bg-background">
      <header className="flex items-center gap-3 border-b bg-paper px-6 py-4">
        <BrandMark />
        <Wordmark />
      </header>
      {token ? (
        <StagePlaceholder
          stage={7}
          title="Accept an invitation"
          summary="This link carries an invitation to a case. Accepting it is built with members and invitations."
          items={[
            "Accept while signed in",
            "Create an account as a new reviewer",
            "Clear message when the invitation is no longer available",
            "Clear message when it was sent to a different email",
          ]}
        />
      ) : (
        <EmptyState
          icon={<MailOpen className="size-5" aria-hidden />}
          title="This invitation link is incomplete"
          className="pt-24"
        >
          Open the link exactly as it appears in your invitation, or ask the partner who invited you
          to send it again.
        </EmptyState>
      )}
    </div>
  );
}
