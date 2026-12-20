import { Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { InlineNotice } from "@/components/feedback/InlineNotice";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, type CaseRole, type Member } from "@/lib/api";
import { caseRoleLabel } from "@/lib/format";
import { useMutation } from "@/lib/hooks/useMutation";
import { CASE_ROLES, ROLE_SUMMARY, isEmail, memberErrorText } from "./model";

/** M2 · POST /cases/{case_id}/members: gives someone already in the firm a role on the case. */
export function AddMemberDialog({
  caseId,
  open,
  onOpenChange,
  onAdded,
}: {
  caseId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: (member: Member) => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<CaseRole>("editor");
  const [touched, setTouched] = useState(false);
  const add = useMutation(async (body: { user_email: string; role: CaseRole }) => {
    onAdded(await api.members.grant(caseId, body));
  });
  const { reset } = add;

  useEffect(() => {
    if (!open) return;
    setEmail("");
    setRole("editor");
    setTouched(false);
    reset();
  }, [open, reset]);

  const invalid = touched && !isEmail(email);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!isEmail(email)) return;
    void add.mutate({ user_email: email.trim(), role });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (add.pending ? undefined : onOpenChange(next))}>
      <DialogContent>
        <form onSubmit={onSubmit} noValidate className="space-y-5">
          <DialogHeader>
            <DialogTitle>Add a member</DialogTitle>
            <DialogDescription>
              For someone who already has an account in your firm. People outside the firm are brought in with an invitation.
            </DialogDescription>
          </DialogHeader>

          {add.error ? <InlineNotice>{memberErrorText(add.error, "add")}</InlineNotice> : null}

          <div className="space-y-2">
            <Label htmlFor="member-email">Email address</Label>
            <Input
              id="member-email"
              type="email"
              autoComplete="off"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={invalid}
              aria-describedby={invalid ? "member-email-error" : undefined}
            />
            {invalid ? (
              <p id="member-email-error" className="text-xs text-destructive">
                Enter the person's email address.
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="member-role">Role on this case</Label>
            <Select value={role} onValueChange={(next) => setRole(next as CaseRole)}>
              <SelectTrigger id="member-role" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CASE_ROLES.map((option) => (
                  <SelectItem key={option} value={option}>
                    {caseRoleLabel(option)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs leading-relaxed text-muted-foreground">{ROLE_SUMMARY[role]}</p>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={add.pending} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={add.pending}>
              {add.pending ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden /> Adding…
                </>
              ) : (
                "Add member"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
