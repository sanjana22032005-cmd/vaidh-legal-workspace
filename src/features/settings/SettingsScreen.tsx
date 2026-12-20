import { LogOut } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { RoleBadge, StatusBadge, UserAvatar } from "@/components/data/badges";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { InlineNotice } from "@/components/feedback/InlineNotice";
import { PageHeader } from "@/components/layout/PageHeader";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { GOOGLE_SIGN_IN_CONFIGURED } from "@/features/auth/googleSignIn";
import { useMe, useSession } from "@/features/auth/session";
import { firmRoleLabel } from "@/lib/format";
import { NOTIFICATION_KINDS, type NotificationKind } from "@/lib/notifications";

function Card({ title, description, badge, children }: { title: string; description?: ReactNode; badge?: ReactNode; children: ReactNode }) {
  const id = `settings-${title.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="rounded-lg border bg-paper p-5 shadow-sheet">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="text-lg font-semibold">
          {title}
        </h2>
        {badge}
      </div>
      {description ? <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm">{children}</dd>
    </div>
  );
}

const FIRM_ROLE_NOTE = {
  partner: "As a partner of the firm you can create new cases. Access to each case still depends on being a member of it.",
  member: "You work on the cases you have been added to. Only partners of the firm can create new cases.",
  guest: "You were invited from outside the firm and can review the cases you were invited to.",
} as const;

/**
 * Account settings. Everything shown comes from GET /auth/me (A3). The API has no endpoint
 * to change a profile, a password or notification choices, so those parts are read-only or
 * marked as previews; the only action that reaches the server is signing out (A2).
 */
export function SettingsScreen() {
  const me = useMe();
  const { logout } = useSession();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  // Preview only: kept in this page's memory and gone on reload.
  const [preferences, setPreferences] = useState<Record<NotificationKind, boolean>>({
    review: true,
    approval: true,
    merge: true,
    comment: true,
    evidence: true,
    access: true,
  });

  async function signOut() {
    setSigningOut(true);
    try {
      await logout();
      toast.success("You have been signed out.");
    } catch {
      // The local session is cleared either way; the guard returns to the sign-in screen.
    } finally {
      setSigningOut(false);
      setConfirmOpen(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-10">
      <PageHeader eyebrow="Your account" title="Settings" description="Your profile, your firm, and how you are signed in." />

      <div className="mt-8 space-y-5">
        <Card
          title="Profile"
          description="How you appear to other members on comments, versions and approvals."
          badge={<StatusBadge>Read-only</StatusBadge>}
        >
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-4">
            <UserAvatar name={me.user.display_name} className="size-12 text-base" />
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="profile-name">Display name</Label>
                <Input id="profile-name" readOnly value={me.user.display_name} className="bg-secondary/40" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="profile-email">Email</Label>
                <Input id="profile-email" readOnly value={me.user.email ?? "Not shown"} className="bg-secondary/40" />
              </div>
            </div>
          </div>
          <InlineNotice kind="note" className="mt-4">
            Your name and email cannot be changed here yet: the server has no way to update a profile. Ask a partner of your
            firm if either is wrong.
          </InlineNotice>
        </Card>

        <Card title="Account" description="How you sign in and what you can reach.">
          <dl className="grid gap-4 sm:grid-cols-2">
            <Fact label="Signs in with">Email and password</Fact>
            <Fact label="Google sign-in">{GOOGLE_SIGN_IN_CONFIGURED ? "Available" : "Not set up yet"}</Fact>
            <Fact label="Password">Cannot be changed here yet: the server has no password change.</Fact>
            <Fact label="Cases you are a member of">{me.case_memberships.length}</Fact>
          </dl>
          {me.case_memberships.length > 0 ? (
            <ul className="mt-4 divide-y rounded-md border" aria-label="Your cases">
              {me.case_memberships.map((membership) => (
                <li key={membership.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3.5 py-2.5">
                  <AppLink
                    dest={{ to: "case", caseId: membership.case_id, tab: "workspace" }}
                    className="min-w-0 truncate text-sm font-medium underline-offset-4 hover:underline"
                  >
                    {membership.case_name}
                    <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{membership.external_ref}</span>
                  </AppLink>
                  <RoleBadge role={membership.role} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground">You are not a member of any case yet.</p>
          )}
        </Card>

        <Card title="Firm">
          <dl className="grid gap-4 sm:grid-cols-2">
            <Fact label="Firm">{me.firm.name}</Fact>
            <Fact label="Your position">{firmRoleLabel(me.firm.firm_role)}</Fact>
          </dl>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{FIRM_ROLE_NOTE[me.firm.firm_role]}</p>
        </Card>

        <Card
          title="Notification preferences"
          description="Which kinds of activity you want to hear about."
          badge={<StatusBadge tone="warning">Preview: not saved</StatusBadge>}
        >
          <InlineNotice kind="note">
            These switches show how the choices will look. The server cannot store them yet, so they affect nothing and
            return to “on” when the page is reloaded. No email or push notification is sent.
          </InlineNotice>
          <ul className="mt-4 divide-y rounded-md border">
            {NOTIFICATION_KINDS.map(({ kind, label, hint }) => (
              <li key={kind} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-3.5 py-3">
                <div className="min-w-0">
                  <p id={`pref-${kind}`} className="text-sm font-medium">
                    {label}
                  </p>
                  <p className="text-xs text-muted-foreground">{hint}</p>
                </div>
                <Switch
                  aria-labelledby={`pref-${kind}`}
                  checked={preferences[kind]}
                  onCheckedChange={(next) => setPreferences((current) => ({ ...current, [kind]: next }))}
                />
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Session" description="You stay signed in on this browser until you sign out or the session ends on the server.">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 text-sm leading-relaxed text-muted-foreground">
              Signed in as <span className="font-medium text-foreground">{me.user.display_name}</span>. Vaidh keeps no
              password or sign-in token in this browser.
            </p>
            <Button variant="outline" onClick={() => setConfirmOpen(true)}>
              <LogOut aria-hidden /> Sign out
            </Button>
          </div>
        </Card>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Sign out of Vaidh?"
        description="You will need your email and password to sign in again."
        confirmLabel="Sign out"
        pending={signingOut}
        onConfirm={() => void signOut()}
      />
    </div>
  );
}
