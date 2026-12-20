import { AlertCircle, Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { describeError, isApiError, mockSignInHints } from "@/lib/api";
import { useMutation } from "@/lib/hooks/useMutation";
import { firmRoleLabel } from "@/lib/format";
import { GoogleSignInButton } from "./GoogleSignInButton";
import { useSession } from "./session";

function loginErrorText(error: unknown): string {
  if (isApiError(error) && error.code === "rate_limited" && error.retryAfter) {
    return `Too many attempts. Try again in ${error.retryAfter} seconds.`;
  }
  return describeError(error).message;
}

export function LoginForm({ onSignedIn }: { onSignedIn: () => void }) {
  const hints = mockSignInHints;
  const { login } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);

  const submit = useMutation(async (credentials: { email: string; password: string }) => {
    await login(credentials);
    onSignedIn();
  });

  const emailMissing = touched && email.trim() === "";
  const passwordMissing = touched && password === "";

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (email.trim() === "" || password === "") return;
    void submit.mutate({ email: email.trim(), password });
  }

  return (
    <div>
      <form onSubmit={onSubmit} noValidate className="space-y-5">
        {submit.error ? (
          <div
            role="alert"
            className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>{loginErrorText(submit.error)}</p>
          </div>
        ) : null}

        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={emailMissing}
            aria-describedby={emailMissing ? "email-error" : undefined}
            className="h-11 bg-paper"
          />
          {emailMissing ? (
            <p id="email-error" className="text-xs text-destructive">
              Enter your email address.
            </p>
          ) : null}
        </div>

        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={passwordMissing}
            aria-describedby={passwordMissing ? "password-error" : undefined}
            className="h-11 bg-paper"
          />
          {passwordMissing ? (
            <p id="password-error" className="text-xs text-destructive">
              Enter your password.
            </p>
          ) : null}
        </div>

        <Button type="submit" className="h-11 w-full" disabled={submit.pending}>
          {submit.pending ? (
            <>
              <Loader2 className="animate-spin" aria-hidden /> Signing in…
            </>
          ) : (
            "Sign in"
          )}
        </Button>
      </form>

      <div className="my-6 flex items-center gap-3" role="separator" aria-label="or">
        <span className="h-px flex-1 bg-border" />
        <span className="eyebrow">Or</span>
        <span className="h-px flex-1 bg-border" />
      </div>

      <GoogleSignInButton onSignedIn={onSignedIn} disabled={submit.pending} />

      {hints ? (
        <section aria-labelledby="demo-accounts" className="mt-10 rounded-lg border bg-paper p-4">
          <h2 id="demo-accounts" className="eyebrow">
            Sample accounts
          </h2>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            The app is running on sample data. Choose a person to fill in the form; the password for
            all of them is <code className="font-mono text-foreground">{hints.password}</code>.
          </p>
          <ul className="mt-3 divide-y">
            {hints.accounts.map((account) => (
              <li key={account.email}>
                <button
                  type="button"
                  onClick={() => {
                    setEmail(account.email);
                    setPassword(hints.password);
                    submit.reset();
                  }}
                  className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-sm px-1 py-2 text-left text-sm hover:bg-accent"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{account.displayName}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {account.firmName}
                    </span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {firmRoleLabel(account.firmRole)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
