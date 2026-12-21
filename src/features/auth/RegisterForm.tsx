import { Link } from "@tanstack/react-router";
import { AlertCircle, CheckCircle2, Circle, Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { PasswordInput } from "@/components/forms/PasswordInput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, describeError, isApiError } from "@/lib/api";
import { useMutation } from "@/lib/hooks/useMutation";
import { cn } from "@/lib/utils";
import { GoogleSignInButton } from "./GoogleSignInButton";
import { evaluatePassword, looksLikeEmail } from "./validation";

function registerErrorText(error: unknown): string {
  if (isApiError(error)) {
    if (error.code === "email_already_registered") {
      return "An account with this email address already exists. Sign in instead.";
    }
    if (error.code === "rate_limited" && error.retryAfter) {
      return `Too many attempts. Try again in ${error.retryAfter} seconds.`;
    }
  }
  return describeError(error).message;
}

const STRENGTH_BAR_COLORS: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: "bg-border",
  1: "bg-destructive",
  2: "bg-warning",
  3: "bg-brass",
  4: "bg-primary",
};

const STRENGTH_TEXT_COLORS: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: "text-muted-foreground",
  1: "text-destructive",
  2: "text-warning",
  3: "text-brass",
  4: "text-primary",
};

export function RegisterForm({
  onRegisteredWithGoogle,
  googleRegistered = false,
}: {
  onRegisteredWithGoogle: () => void;
  googleRegistered?: boolean;
}) {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const [createdEmail, setCreatedEmail] = useState<string | null>(null);
  const [createdMessage, setCreatedMessage] = useState<string | null>(null);

  const strength = evaluatePassword(password);

  const submit = useMutation(
    async (payload: {
      full_name: string;
      email: string;
      password: string;
      confirm_password: string;
    }) => {
      const resp = await api.auth.register(payload);
      setCreatedEmail(resp.user.email ?? payload.email);
      setCreatedMessage(resp.message);
      setPassword("");
      setConfirmPassword("");
      toast.success("Account created successfully.");
    },
  );

  const nameProblem = !touched ? null : fullName.trim() === "" ? "Enter your full name." : null;

  const emailProblem = !touched
    ? null
    : email.trim() === ""
      ? "Enter your work email address."
      : looksLikeEmail(email)
        ? null
        : "Enter a complete email address, such as name@firm.example.";

  const passwordProblem = !touched
    ? null
    : password === ""
      ? "Enter a password."
      : !strength.valid
        ? "Use at least 10 characters with uppercase, lowercase, and a number."
        : null;

  const confirmProblem = !touched
    ? null
    : confirmPassword === ""
      ? "Confirm your password."
      : confirmPassword !== password
        ? "Passwords do not match."
        : null;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (
      submit.pending ||
      fullName.trim() === "" ||
      !looksLikeEmail(email) ||
      !strength.valid ||
      confirmPassword !== password
    ) {
      return;
    }
    void submit.mutate({
      full_name: fullName.trim(),
      email: email.trim().toLowerCase(),
      password,
      confirm_password: confirmPassword,
    });
  }

  if (createdEmail || googleRegistered) {
    return (
      <div role="status" className="rounded-lg border border-primary/25 bg-paper p-6 shadow-xs">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">Account created</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              {createdMessage ??
                "Your Vaidh account has been created with Google. You can now sign in."}
            </p>
            {createdEmail ? (
              <p className="mt-2 text-xs text-muted-foreground">
                Registered email:{" "}
                <span className="font-medium text-foreground">{createdEmail}</span>
              </p>
            ) : null}
            <p className="mt-3 rounded-md border border-dashed border-input bg-background/70 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
              For client confidentiality, new accounts start without access to any firm or case. A
              partner must invite you before you can view case files.
            </p>
            <Button asChild className="mt-5 h-11 w-full">
              <Link to="/login">Proceed to Sign In</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        {submit.error ? (
          <div
            role="alert"
            className="flex gap-2.5 rounded-md border border-destructive/25 bg-destructive-soft px-3.5 py-3 text-sm text-destructive"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>{registerErrorText(submit.error)}</p>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="full-name">Full Name</Label>
          <Input
            id="full-name"
            type="text"
            autoComplete="name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            aria-invalid={nameProblem !== null}
            aria-describedby={nameProblem ? "full-name-error" : undefined}
            disabled={submit.pending}
            className="h-11"
            placeholder="e.g. Ananya Sharma"
          />
          {nameProblem ? (
            <p id="full-name-error" className="text-xs text-destructive">
              {nameProblem}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="register-email">Work Email</Label>
          <Input
            id="register-email"
            type="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={emailProblem !== null}
            aria-describedby={emailProblem ? "register-email-error" : undefined}
            disabled={submit.pending}
            className="h-11"
            placeholder="name@firm.example"
          />
          {emailProblem ? (
            <p id="register-email-error" className="text-xs text-destructive">
              {emailProblem}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="register-password">Password</Label>
          <PasswordInput
            id="register-password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={passwordProblem !== null}
            aria-describedby={passwordProblem ? "register-password-error" : "password-strength"}
            disabled={submit.pending}
            className="h-11"
          />

          <div id="password-strength" className="space-y-2 pt-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Password strength</span>
              <span className={cn("font-medium", STRENGTH_TEXT_COLORS[strength.score])}>
                {password.length > 0 ? strength.label : "Not entered"}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1.5" aria-hidden>
              {[1, 2, 3, 4].map((step) => (
                <div
                  key={step}
                  className={cn(
                    "h-1.5 rounded-full transition-colors",
                    strength.score >= step ? STRENGTH_BAR_COLORS[strength.score] : "bg-border",
                  )}
                />
              ))}
            </div>
            <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              {[
                { ok: strength.checks.minLength, label: "10+ characters" },
                { ok: strength.checks.hasUpper, label: "Uppercase letter" },
                { ok: strength.checks.hasLower, label: "Lowercase letter" },
                { ok: strength.checks.hasDigit, label: "One number" },
              ].map((item) => (
                <li
                  key={item.label}
                  className={cn("flex items-center gap-1.5", item.ok && "text-primary")}
                >
                  {item.ok ? (
                    <CheckCircle2 className="size-3 shrink-0" aria-hidden />
                  ) : (
                    <Circle className="size-3 shrink-0 opacity-60" aria-hidden />
                  )}
                  {item.label}
                </li>
              ))}
            </ul>
          </div>

          {passwordProblem ? (
            <p id="register-password-error" className="text-xs text-destructive">
              {passwordProblem}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="confirm-password">Confirm Password</Label>
          <PasswordInput
            id="confirm-password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            aria-invalid={confirmProblem !== null}
            aria-describedby={confirmProblem ? "confirm-password-error" : undefined}
            disabled={submit.pending}
            className="h-11"
          />
          {confirmProblem ? (
            <p id="confirm-password-error" className="text-xs text-destructive">
              {confirmProblem}
            </p>
          ) : null}
        </div>

        <Button
          type="submit"
          className="mt-2 h-11 w-full"
          disabled={submit.pending}
          aria-busy={submit.pending}
        >
          {submit.pending ? (
            <>
              <Loader2 className="animate-spin" aria-hidden /> Creating account…
            </>
          ) : (
            "Create Account"
          )}
        </Button>
      </form>

      <div className="my-5 flex items-center gap-3" role="separator" aria-label="or">
        <span className="h-px flex-1 bg-border" />
        <span className="eyebrow">Or</span>
        <span className="h-px flex-1 bg-border" />
      </div>

      <GoogleSignInButton
        intent="register"
        onSignedIn={onRegisteredWithGoogle}
        disabled={submit.pending}
      />

      <p className="mt-6 text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link to="/login" className="font-medium text-primary underline-offset-4 hover:underline">
          Sign In
        </Link>
      </p>
    </div>
  );
}
