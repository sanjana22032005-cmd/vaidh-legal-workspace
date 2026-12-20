import { Check, Copy, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { InlineNotice } from "@/components/feedback/InlineNotice";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { API_MODE, api, type CreateInvitationRequest, type InvitationRole } from "@/lib/api";
import { caseRoleLabel, formatDateTime } from "@/lib/format";
import { useIdempotencyKey } from "@/lib/hooks/useIdempotencyKey";
import { useMutation } from "@/lib/hooks/useMutation";
import { EXPIRY_OPTIONS, ROLE_SUMMARY, invitationErrorText, inviteLink, isEmail } from "./model";

interface Sent {
  email: string;
  role: InvitationRole;
  expiresAt: string;
  /** Held only while this dialog is open; never stored or logged. */
  link: string;
  token: string;
}

/**
 * I1 · POST /cases/{case_id}/invitations. The server returns the token once; this dialog
 * shows it as a link to copy and forgets it when closed. Vaidh sends no email here.
 */
export function InviteDialog({
  caseId,
  open,
  onOpenChange,
  onSent,
  onTryLink,
}: {
  caseId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSent: () => void;
  /** Sample mode only: opens the acceptance page inside the app, where the sample data is still in memory. */
  onTryLink?: ((token: string) => void) | undefined;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InvitationRole>("reviewer");
  const [hours, setHours] = useState(48);
  const [touched, setTouched] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const keyFor = useIdempotencyKey();

  const create = useMutation(async (body: CreateInvitationRequest) => {
    const created = await api.invitations.create(caseId, body, { idempotencyKey: keyFor(JSON.stringify(body)) });
    setSent({
      email: created.invited_email,
      role: created.case_role,
      expiresAt: created.expires_at,
      link: inviteLink(window.location.origin, created.token),
      token: created.token,
    });
    onSent();
  });
  const { reset } = create;

  useEffect(() => {
    if (!open) return;
    setEmail("");
    setRole("reviewer");
    setHours(48);
    setTouched(false);
    setSent(null);
    setCopied(null);
    reset();
  }, [open, reset]);

  const invalid = touched && !isEmail(email);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!isEmail(email)) return;
    void create.mutate({ email: email.trim(), case_role: role, expires_in_hours: hours });
  }

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (create.pending ? undefined : onOpenChange(next))}>
      <DialogContent>
        {sent ? (
          <div className="space-y-5">
            <DialogHeader>
              <DialogTitle>Invitation created</DialogTitle>
              <DialogDescription>
                For {sent.email}, as {caseRoleLabel(sent.role).toLowerCase()}. Open until {formatDateTime(sent.expiresAt)}.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="invite-link">Invitation link</Label>
              <div className="flex gap-2">
                <Input id="invite-link" readOnly value={sent.link} className="font-mono text-xs" onFocus={(event) => event.target.select()} />
                <Button type="button" variant="outline" onClick={() => void copy(sent.link)}>
                  {copied === "yes" ? <Check aria-hidden /> : <Copy aria-hidden />}
                  {copied === "yes" ? "Copied" : "Copy"}
                </Button>
              </div>
              <p role="status" className="text-xs leading-relaxed text-muted-foreground">
                {copied === "failed"
                  ? "The link could not be copied automatically. Select it and copy it yourself."
                  : "Copy this link now and send it to the person yourself. It is shown only this once and works a single time."}
              </p>
            </div>
            <InlineNotice kind="note">
              {API_MODE === "mock"
                ? "No email is sent. Sample data is kept in this page's memory and starts again on reload, so the pasted link will not be recognised in a new tab. To try accepting it, use “Try the acceptance page”."
                : "Vaidh does not email this link for you."}{" "}
              Only the invited address can accept it.
            </InlineNotice>
            <DialogFooter>
              {API_MODE === "mock" && onTryLink ? (
                <Button type="button" variant="outline" onClick={() => onTryLink(sent.token)}>
                  Try the acceptance page
                </Button>
              ) : null}
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={onSubmit} noValidate className="space-y-5">
            <DialogHeader>
              <DialogTitle>Invite someone to this case</DialogTitle>
              <DialogDescription>
                Creates a single-use link for one email address. A person from outside the firm joins as a guest.
              </DialogDescription>
            </DialogHeader>

            {create.error ? <InlineNotice>{invitationErrorText(create.error)}</InlineNotice> : null}

            <div className="space-y-2">
              <Label htmlFor="invite-email">Email address</Label>
              <Input
                id="invite-email"
                type="email"
                autoComplete="off"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                aria-invalid={invalid}
                aria-describedby={invalid ? "invite-email-error" : undefined}
              />
              {invalid ? (
                <p id="invite-email-error" className="text-xs text-destructive">
                  Enter a valid email address.
                </p>
              ) : null}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="invite-role">Role</Label>
                <Select value={role} onValueChange={(next) => setRole(next as InvitationRole)}>
                  <SelectTrigger id="invite-role" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="reviewer">Reviewer</SelectItem>
                    <SelectItem value="editor">Editor</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="invite-expiry">Open for</Label>
                <Select value={String(hours)} onValueChange={(next) => setHours(Number(next))}>
                  <SelectTrigger id="invite-expiry" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXPIRY_OPTIONS.map((option) => (
                      <SelectItem key={option.hours} value={String(option.hours)}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {ROLE_SUMMARY[role]}
              {role === "editor" ? " A guest from outside the firm can only be a reviewer, so an editor invitation works only for someone who already has an account in your firm." : ""}
            </p>

            <DialogFooter>
              <Button type="button" variant="outline" disabled={create.pending} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={create.pending}>
                {create.pending ? (
                  <>
                    <Loader2 className="animate-spin" aria-hidden /> Creating…
                  </>
                ) : (
                  "Create invitation"
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
