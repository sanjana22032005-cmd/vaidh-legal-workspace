import { MailPlus, UserPlus, UserX, Users } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { RoleBadge, StatusBadge, UserAvatar } from "@/components/data/badges";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { InlineNotice } from "@/components/feedback/InlineNotice";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useMe, useSession } from "@/features/auth/session";
import { useCan, useCase } from "@/features/cases/CaseLayout";
import { api, type CaseRole, type Invitation, type InvitationStatus, type Member } from "@/lib/api";
import { caseRoleLabel, formatDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks/useAsync";
import { useMutation } from "@/lib/hooks/useMutation";
import { cn } from "@/lib/utils";
import { AddMemberDialog } from "./AddMemberDialog";
import { InviteDialog } from "./InviteDialog";
import {
  CASE_ROLES,
  INVITATION_STATUSES,
  INVITATION_STATUS_LABEL,
  filterInvitations,
  invitationCounts,
  invitationErrorText,
  memberErrorText,
  splitMembers,
} from "./model";

type Pending =
  | { kind: "role"; member: Member; role: CaseRole }
  | { kind: "revoke"; member: Member }
  | { kind: "reinstate"; member: Member }
  | { kind: "revoke-invitation"; invitation: Invitation };

const INVITATION_TONE: Record<InvitationStatus, "warning" | "success" | "neutral" | "danger"> = {
  pending: "warning",
  accepted: "success",
  expired: "neutral",
  revoked: "danger",
};

function Section({ title, description, actions, children }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-10 first:mt-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold">{title}</h2>
          {description ? <p className="mt-1 max-w-prose text-sm leading-relaxed text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function MemberRow({
  member,
  isMe,
  manage,
  busy,
  onRole,
  onRevoke,
  onReinstate,
}: {
  member: Member;
  isMe: boolean;
  manage: boolean;
  busy: boolean;
  onRole: (role: CaseRole) => void;
  onRevoke: () => void;
  onReinstate: () => void;
}) {
  const revoked = member.status === "revoked";
  return (
    <li className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-3">
        <UserAvatar name={member.user.display_name} {...(revoked ? { className: "bg-muted text-muted-foreground" } : {})} />
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate font-medium">{member.user.display_name}</span>
            {isMe ? <span className="text-xs text-muted-foreground">(you)</span> : null}
            {member.via_invitation ? <StatusBadge>Joined by invitation</StatusBadge> : null}
          </p>
          {member.user.email ? <p className="truncate text-sm text-muted-foreground">{member.user.email}</p> : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        {revoked ? <StatusBadge tone="danger">Access removed</StatusBadge> : <StatusBadge tone="success">Active</StatusBadge>}
        {manage && !revoked ? (
          <Select value={member.role} onValueChange={(next) => (next === member.role ? undefined : onRole(next as CaseRole))} disabled={busy}>
            <SelectTrigger className="h-8 w-32 bg-paper" aria-label={`Role of ${member.user.display_name}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CASE_ROLES.map((role) => (
                <SelectItem key={role} value={role}>
                  {caseRoleLabel(role)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <RoleBadge role={member.role} />
        )}
        {manage ? (
          revoked ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={onReinstate}>
              Reinstate
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={busy} onClick={onRevoke} aria-label={`Remove access of ${member.user.display_name}`}>
              <UserX aria-hidden /> Remove access
            </Button>
          )
        ) : null}
      </div>
    </li>
  );
}

export function MembersScreen({
  invitationStatus,
  onInvitationStatusChange,
  onTryInvitation,
}: {
  invitationStatus: InvitationStatus | undefined;
  onInvitationStatusChange: (status: InvitationStatus | undefined) => void;
  /** Opens the invitation acceptance page for a token just created (used in sample mode only). */
  onTryInvitation?: (token: string) => void;
}) {
  const { detail, refetch: refetchCase } = useCase();
  const me = useMe();
  const { refresh } = useSession();
  const manage = useCan("members.manage");
  const caseId = detail.id;

  const members = useAsync((signal) => api.members.list(caseId, { signal }), [caseId]);
  // I2 needs members.manage; without it the call is never made.
  const invitations = useAsync(
    (signal) => (manage ? api.invitations.list(caseId, { signal }) : Promise.resolve(null)),
    [caseId, manage],
  );
  const lastMembers = useRef<{ caseId: string; items: Member[] } | null>(null);
  if (members.status === "success") lastMembers.current = { caseId, items: members.data.items };
  const lastInvitations = useRef<{ caseId: string; items: Invitation[] } | null>(null);
  if (invitations.status === "success" && invitations.data) lastInvitations.current = { caseId, items: invitations.data.items };
  const memberItems = lastMembers.current?.caseId === caseId ? lastMembers.current.items : null;
  const invitationItems = lastInvitations.current?.caseId === caseId ? lastInvitations.current.items : null;

  const [addOpen, setAddOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [problem, setProblem] = useState<{ where: "members" | "invitations"; text: string } | null>(null);

  const act = useMutation(async (action: Pending) => {
    try {
      if (action.kind === "revoke-invitation") {
        await api.invitations.revoke(caseId, action.invitation.id);
        toast.success(`The invitation to ${action.invitation.invited_email} was revoked.`);
        invitations.refetch();
      } else {
        const { member } = action;
        const options = { membershipVersion: member.membership_version };
        if (action.kind === "role") {
          await api.members.update(caseId, member.id, { role: action.role }, options);
          toast.success(`${member.user.display_name} is now ${caseRoleLabel(action.role).toLowerCase()}.`);
        } else if (action.kind === "reinstate") {
          await api.members.update(caseId, member.id, { status: "active" }, options);
          toast.success(`${member.user.display_name} has access again.`);
        } else {
          await api.members.revoke(caseId, member.id, options);
          toast.success(`${member.user.display_name} no longer has access to this case.`);
        }
        members.refetch();
        // My own role or access changed: what I may do comes from the server again.
        if (member.user.id === me.user.id) {
          await refresh();
          refetchCase();
        }
      }
      setProblem(null);
    } catch (error) {
      if (action.kind === "revoke-invitation") {
        setProblem({ where: "invitations", text: invitationErrorText(error) });
        invitations.refetch();
      } else {
        setProblem({ where: "members", text: memberErrorText(error, action.kind) });
        members.refetch();
      }
    } finally {
      setPending(null);
    }
  });

  const split = memberItems ? splitMembers(memberItems) : null;
  const counts = invitationItems ? invitationCounts(invitationItems) : null;
  const shownInvitations = invitationItems ? filterInvitations(invitationItems, invitationStatus) : [];

  const confirm = pending ? confirmText(pending, detail.name) : null;

  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-10">
      <Section
        title="Members"
        description={
          manage
            ? "Everyone with access to this case and their role. A change of role or removal takes effect immediately."
            : "Everyone with access to this case and their role. Only a partner on the case can change this list."
        }
        actions={
          manage ? (
            <>
              <Button variant="outline" onClick={() => setInviteOpen(true)}>
                <MailPlus aria-hidden /> Invite by email
              </Button>
              <Button onClick={() => setAddOpen(true)}>
                <UserPlus aria-hidden /> Add member
              </Button>
            </>
          ) : undefined
        }
      >
        {problem?.where === "members" ? <InlineNotice className="mb-4">{problem.text}</InlineNotice> : null}
        <div className="overflow-hidden rounded-lg border bg-paper shadow-sheet">
          {!split ? (
            members.status === "error" ? (
              <ErrorState error={members.error} onRetry={members.refetch} title="The members could not be loaded" />
            ) : (
              <ListSkeleton rows={4} />
            )
          ) : split.active.length === 0 ? (
            <EmptyState icon={<Users className="size-5" aria-hidden />} title="No active members">
              Nobody has access to this case at the moment.
            </EmptyState>
          ) : (
            <ul className="divide-y" aria-label="Active members">
              {split.active.map((member) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  isMe={member.user.id === me.user.id}
                  manage={manage}
                  busy={act.pending}
                  onRole={(role) => setPending({ kind: "role", member, role })}
                  onRevoke={() => setPending({ kind: "revoke", member })}
                  onReinstate={() => setPending({ kind: "reinstate", member })}
                />
              ))}
            </ul>
          )}
        </div>
      </Section>

      {split && split.revoked.length > 0 ? (
        <Section title="Former members" description="People whose access was removed. They are kept on record; nothing they wrote is deleted.">
          <div className="overflow-hidden rounded-lg border bg-paper shadow-sheet">
            <ul className="divide-y" aria-label="Former members">
              {split.revoked.map((member) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  isMe={member.user.id === me.user.id}
                  manage={manage}
                  busy={act.pending}
                  onRole={() => undefined}
                  onRevoke={() => undefined}
                  onReinstate={() => setPending({ kind: "reinstate", member })}
                />
              ))}
            </ul>
          </div>
        </Section>
      ) : null}

      {manage ? (
        <Section
          title="Invitations"
          description="Single-use links for people who are not yet on the case. Vaidh does not email them; the link is shown once when the invitation is created."
          actions={
            <Button variant="outline" onClick={() => setInviteOpen(true)}>
              <MailPlus aria-hidden /> New invitation
            </Button>
          }
        >
          {problem?.where === "invitations" ? <InlineNotice className="mb-4">{problem.text}</InlineNotice> : null}
          {counts ? (
            <div role="group" aria-label="Invitation status" className="mb-4 flex flex-wrap gap-1.5">
              {([undefined, ...INVITATION_STATUSES] as const).map((status) => {
                const active = invitationStatus === status;
                const count = status ? counts[status] : (invitationItems?.length ?? 0);
                return (
                  <button
                    key={status ?? "all"}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onInvitationStatusChange(status)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-sm transition-colors",
                      active ? "border-primary bg-primary text-primary-foreground" : "bg-paper text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {status ? INVITATION_STATUS_LABEL[status] : "All"} ({count})
                  </button>
                );
              })}
            </div>
          ) : null}
          <div className="overflow-hidden rounded-lg border bg-paper shadow-sheet">
            {!invitationItems ? (
              invitations.status === "error" ? (
                <ErrorState error={invitations.error} onRetry={invitations.refetch} title="The invitations could not be loaded" />
              ) : (
                <ListSkeleton rows={3} />
              )
            ) : shownInvitations.length === 0 ? (
              <EmptyState
                icon={<MailPlus className="size-5" aria-hidden />}
                title={invitationItems.length === 0 ? "No invitations yet" : `No ${invitationStatus ? INVITATION_STATUS_LABEL[invitationStatus].toLowerCase() : ""} invitations`}
              >
                {invitationItems.length === 0
                  ? "Invite an outside reviewer by email to give them access to this case only."
                  : "Choose another status to see the rest."}
              </EmptyState>
            ) : (
              <ul className="divide-y" aria-label="Invitations">
                {shownInvitations.map((invitation) => (
                  <li key={invitation.id} className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{invitation.invited_email}</p>
                      <p className="mt-0.5 text-sm text-muted-foreground">
                        {invitation.status === "accepted" && invitation.accepted_at
                          ? `Accepted ${formatDateTime(invitation.accepted_at)}`
                          : invitation.status === "revoked" && invitation.revoked_at
                            ? `Revoked ${formatDateTime(invitation.revoked_at)}`
                            : invitation.status === "expired"
                              ? `Expired ${formatDateTime(invitation.expires_at)}`
                              : `Open until ${formatDateTime(invitation.expires_at)}`}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                      <RoleBadge role={invitation.case_role} />
                      <StatusBadge tone={INVITATION_TONE[invitation.status]}>{INVITATION_STATUS_LABEL[invitation.status]}</StatusBadge>
                      {invitation.status === "pending" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={act.pending}
                          onClick={() => setPending({ kind: "revoke-invitation", invitation })}
                          aria-label={`Revoke the invitation to ${invitation.invited_email}`}
                        >
                          Revoke
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Section>
      ) : null}

      {manage ? (
        <>
          <AddMemberDialog
            caseId={caseId}
            open={addOpen}
            onOpenChange={setAddOpen}
            onAdded={(member) => {
              setAddOpen(false);
              setProblem(null);
              toast.success(`${member.user.display_name} was added as ${caseRoleLabel(member.role).toLowerCase()}.`);
              members.refetch();
            }}
          />
          <InviteDialog caseId={caseId} open={inviteOpen} onOpenChange={setInviteOpen} onSent={invitations.refetch} onTryLink={onTryInvitation} />
          <ConfirmDialog
            open={pending !== null}
            onOpenChange={(open) => (open ? undefined : setPending(null))}
            title={confirm?.title ?? ""}
            description={confirm?.description ?? ""}
            confirmLabel={confirm?.confirmLabel ?? "Confirm"}
            destructive={confirm?.destructive ?? false}
            pending={act.pending}
            onConfirm={() => (pending ? void act.mutate(pending) : undefined)}
          />
        </>
      ) : null}
    </div>
  );
}

function confirmText(pending: Pending, caseName: string): { title: string; description: string; confirmLabel: string; destructive: boolean } {
  switch (pending.kind) {
    case "role": {
      const name = pending.member.user.display_name;
      const from = caseRoleLabel(pending.member.role).toLowerCase();
      const to = caseRoleLabel(pending.role).toLowerCase();
      return {
        title: `Make ${name} ${pending.role === "editor" ? "an" : "a"} ${to}?`,
        description:
          pending.member.role === "partner"
            ? `${name} is a ${from} now. The change applies immediately, and any approval ${name} has given that is still waiting to be merged stops counting.`
            : `${name} is ${from === "editor" ? "an" : "a"} ${from} now. The change applies immediately, including in any draft they have open.`,
        confirmLabel: "Change role",
        destructive: false,
      };
    }
    case "revoke":
      return {
        title: `Remove ${pending.member.user.display_name} from this case?`,
        description: `${pending.member.user.display_name} loses access to “${caseName}” immediately. Their earlier work stays on record, and you can reinstate them later.`,
        confirmLabel: "Remove access",
        destructive: true,
      };
    case "reinstate":
      return {
        title: `Give ${pending.member.user.display_name} access again?`,
        description: `${pending.member.user.display_name} returns to “${caseName}” as ${caseRoleLabel(pending.member.role).toLowerCase()}.`,
        confirmLabel: "Reinstate",
        destructive: false,
      };
    case "revoke-invitation":
      return {
        title: "Revoke this invitation?",
        description: `The link sent to ${pending.invitation.invited_email} stops working. You can create a new invitation afterwards.`,
        confirmLabel: "Revoke invitation",
        destructive: true,
      };
  }
}
