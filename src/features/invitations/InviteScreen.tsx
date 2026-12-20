import { CheckCircle2, Loader2, MailOpen, MailX } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { InlineNotice } from "@/components/feedback/InlineNotice";
import { ErrorState, FullPageLoader } from "@/components/feedback/states";
import { PasswordInput } from "@/components/forms/PasswordInput";
import { BrandMark, Wordmark } from "@/components/layout/Brand";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoginForm } from "@/features/auth/LoginForm";
import { useSession } from "@/features/auth/session";
import { api, describeError, hasCode, isApiError, type RedeemInvitationResponse } from "@/lib/api";
import { caseRoleLabel } from "@/lib/format";
import { useMutation } from "@/lib/hooks/useMutation";
import { cn } from "@/lib/utils";

/** The server's minimum (OpenAPI `RedeemNewUserPayload.password`). */
const MIN_PASSWORD = 10;
const MAX_NAME = 200;

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <header className="flex h-12 items-center gap-2.5 border-b bg-paper px-4 sm:px-6">
        <BrandMark className="size-7" />
        <Wordmark className="text-lg" />
      </header>
      <main className="mx-auto w-full max-w-lg px-4 py-8 sm:px-6 sm:py-12">{children}</main>
    </div>
  );
}

function Panel({ icon, title, children, actions }: { icon: ReactNode; title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="panel p-5 sm:p-7">
      <div className="flex size-10 items-center justify-center rounded-md border bg-secondary text-muted-foreground">{icon}</div>
      <h1 className="page-title mt-4">{title}</h1>
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-muted-foreground">{children}</div>
      {actions ? <div className="mt-6 flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

function redeemErrorText(error: unknown): string {
  if (isApiError(error) && error.code === "rate_limited") {
    return error.retryAfter ? `Too many attempts. Try again in ${error.retryAfter} seconds.` : "Too many attempts. Please wait a moment and try again.";
  }
  if (hasCode(error, "validation_error")) {
    const field = error.details["field"];
    if (field === "new_user.password") return `Choose a longer password: at least ${MIN_PASSWORD} characters, and not an easy one to guess.`;
    if (field === "new_user.display_name") return "Enter your name.";
    if (error.details["reason"] === "guest_reviewer_only") {
      return "This invitation is for an editor, which needs an account in the firm. Ask the partner who invited you to send a reviewer invitation instead.";
    }
    return "The server did not accept these details. Check your name and choose a longer password.";
  }
  return describeError(error).message;
}

/**
 * I4 · POST /invitations/redeem. The token comes from the link, is sent once to the server
 * and is never stored, logged or shown. The server does not say why an invitation is
 * unavailable (unknown, used, expired and revoked look the same), so neither does this page.
 */
export function InviteScreen({
  token,
  onOpenCase,
  onOpenCases,
}: {
  token: string | undefined;
  onOpenCase: (caseId: string) => void;
  onOpenCases: () => void;
}) {
  const { state, refresh, logout } = useSession();
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [touched, setTouched] = useState(false);
  const [joined, setJoined] = useState<RedeemInvitationResponse | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);

  const redeem = useMutation(async (newUser: { display_name: string; password: string } | null) => {
    if (!token) return;
    try {
      const result = await api.invitations.redeem(newUser ? { token, new_user: newUser } : { token });
      // Memberships (and, for a new account, the session) are read from the server again.
      await refresh();
      setJoined(result);
    } catch (error) {
      if (hasCode(error, "login_required")) {
        setNeedsLogin(true);
        setMode("existing");
        return;
      }
      throw error;
    }
  });
  const signOut = useMutation(async () => {
    redeem.reset();
    await logout().catch(() => undefined);
  });

  if (!token) {
    return (
      <Shell>
        <Panel icon={<MailOpen className="size-5" aria-hidden />} title="This invitation link is incomplete">
          <p>Open the link exactly as it appears in your invitation, or ask the partner who invited you to send it again.</p>
        </Panel>
      </Shell>
    );
  }

  if (joined) {
    return (
      <Shell>
        <Panel
          icon={<CheckCircle2 className="size-5 text-success" aria-hidden />}
          title="You have joined the case"
          actions={<Button onClick={() => onOpenCase(joined.case.id)}>Open {joined.case.name}</Button>}
        >
          <p role="status">
            You now have access to <span className="font-medium text-foreground">{joined.case.name}</span> as{" "}
            {caseRoleLabel(joined.role).toLowerCase()}. This invitation has been used and cannot be used again.
          </p>
        </Panel>
      </Shell>
    );
  }

  if (state.status === "loading") return <FullPageLoader label="Checking your session" />;
  if (state.status === "error") {
    return (
      <Shell>
        <ErrorState error={state.error} onRetry={() => void refresh()} title="Vaidh could not start" />
      </Shell>
    );
  }

  if (hasCode(redeem.error, "invitation_unavailable")) {
    const signedIn = state.status === "authenticated";
    return (
      <Shell>
        <Panel
          icon={<MailX className="size-5" aria-hidden />}
          title="This invitation is no longer available"
          actions={signedIn ? <Button onClick={onOpenCases}>Go to my cases</Button> : undefined}
        >
          <p role="alert">
            It may have been used already, withdrawn, or it may have expired. Ask the partner who invited you for a new
            invitation.
          </p>
        </Panel>
      </Shell>
    );
  }

  if (state.status === "authenticated") {
    const { user } = state.me;
    const mismatch = hasCode(redeem.error, "email_mismatch");
    return (
      <Shell>
        <Panel
          icon={<MailOpen className="size-5" aria-hidden />}
          title={mismatch ? "This invitation is for a different email address" : "You have been invited to a case"}
          actions={
            mismatch ? (
              <>
                <Button disabled={signOut.pending} onClick={() => void signOut.mutate(undefined)}>
                  {signOut.pending ? <Loader2 className="animate-spin" aria-hidden /> : null} Sign out and use another account
                </Button>
                <Button variant="outline" onClick={onOpenCases}>
                  Go to my cases
                </Button>
              </>
            ) : (
              <>
                <Button disabled={redeem.pending} onClick={() => void redeem.mutate(null)}>
                  {redeem.pending ? (
                    <>
                      <Loader2 className="animate-spin" aria-hidden /> Accepting…
                    </>
                  ) : (
                    "Accept invitation"
                  )}
                </Button>
                <Button variant="outline" disabled={redeem.pending} onClick={onOpenCases}>
                  Not now
                </Button>
              </>
            )
          }
        >
          {mismatch ? (
            <p role="alert">
              You are signed in as <span className="font-medium text-foreground">{user.email ?? user.display_name}</span>, but the
              invitation was sent to another address. Sign in with the address it was sent to.
            </p>
          ) : (
            <>
              <p>
                You are signed in as <span className="font-medium text-foreground">{user.display_name}</span>
                {user.email ? ` (${user.email})` : ""}. Accepting adds the case to your account. The case and your role are shown
                once you accept.
              </p>
              {redeem.error ? <InlineNotice>{redeemErrorText(redeem.error)}</InlineNotice> : null}
            </>
          )}
        </Panel>
      </Shell>
    );
  }

  const nameMissing = touched && name.trim() === "";
  const passwordShort = touched && password.length < MIN_PASSWORD;
  const repeatWrong = touched && repeat !== password;

  function onCreate(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (name.trim() === "" || password.length < MIN_PASSWORD || repeat !== password) return;
    void redeem.mutate({ display_name: name.trim(), password });
  }

  return (
    <Shell>
      <div className="panel p-5 sm:p-7">
        <div className="flex size-10 items-center justify-center rounded-md border bg-secondary text-muted-foreground">
          <MailOpen className="size-5" aria-hidden />
        </div>
        <h1 className="page-title mt-4">You have been invited to a case</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          To accept, create your account or sign in. The case and your role are shown once you accept.
        </p>

        <div role="tablist" aria-label="How to accept" className="mt-6 grid grid-cols-2 gap-0.5 rounded-md border bg-secondary p-0.5">
          {(
            [
              ["new", "I am new to Vaidh"],
              ["existing", "I have an account"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={mode === value}
              onClick={() => {
                setMode(value);
                redeem.reset();
              }}
              className={cn(
                "cursor-pointer rounded px-3 py-2 text-sm transition-colors",
                mode === value ? "bg-paper font-medium text-foreground shadow-sheet" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {mode === "new" ? (
          <form onSubmit={onCreate} noValidate className="mt-6 space-y-5">
            {redeem.error ? <InlineNotice>{redeemErrorText(redeem.error)}</InlineNotice> : null}
            <p className="text-sm leading-relaxed text-muted-foreground">
              Your account is created for the email address the invitation was sent to.
            </p>
            <div className="space-y-2">
              <Label htmlFor="invite-name">Your name</Label>
              <Input
                id="invite-name"
                autoComplete="name"
                maxLength={MAX_NAME}
                value={name}
                onChange={(event) => setName(event.target.value)}
                aria-invalid={nameMissing}
                aria-describedby={nameMissing ? "invite-name-error" : undefined}
                className="h-11"
              />
              {nameMissing ? (
                <p id="invite-name-error" className="text-xs text-destructive">
                  Enter your name as others should see it.
                </p>
              ) : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="invite-password">Choose a password</Label>
              <PasswordInput
                id="invite-password"
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={passwordShort}
                aria-describedby="invite-password-help"
                className="h-11"
              />
              <p id="invite-password-help" className={cn("text-xs", passwordShort ? "text-destructive" : "text-muted-foreground")}>
                At least {MIN_PASSWORD} characters.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="invite-repeat">Repeat the password</Label>
              <Input
                id="invite-repeat"
                type="password"
                autoComplete="new-password"
                value={repeat}
                onChange={(event) => setRepeat(event.target.value)}
                aria-invalid={repeatWrong}
                aria-describedby={repeatWrong ? "invite-repeat-error" : undefined}
                className="h-11"
              />
              {repeatWrong ? (
                <p id="invite-repeat-error" className="text-xs text-destructive">
                  The two passwords do not match.
                </p>
              ) : null}
            </div>
            <Button type="submit" className="h-11 w-full" disabled={redeem.pending}>
              {redeem.pending ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden /> Creating your account…
                </>
              ) : (
                "Create account and accept"
              )}
            </Button>
          </form>
        ) : (
          <div className="mt-6">
            {needsLogin ? (
              <InlineNotice kind="note" className="mb-5">
                The invited email address already has an account. Sign in with it, then accept the invitation.
              </InlineNotice>
            ) : (
              <p className="mb-5 text-sm leading-relaxed text-muted-foreground">
                Sign in with the email address the invitation was sent to. You accept on the next step.
              </p>
            )}
            <LoginForm onSignedIn={() => redeem.reset()} />
          </div>
        )}
      </div>
    </Shell>
  );
}
