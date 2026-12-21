import { AlertCircle, Info, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { API_MODE } from "@/lib/api";
import { API_BASE_URL } from "@/lib/api/config";
import { cn } from "@/lib/utils";
import {
  checkGoogleSignInConfigured,
  GOOGLE_SIGN_IN_CONFIGURED,
  googleSignInNotice,
  parseGoogleOAuthErrorParam,
  startGoogleSignIn,
  type GoogleSignInStatus,
} from "./googleSignIn";
import { useSession } from "./session";

/** Google's multicolor "G", unchanged, as its branding guidelines require. */
function GoogleLogo() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-[18px] shrink-0"
    >
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

/**
 * "Continue with Google". Queries backend configuration in real mode; starts the
 * server-side Authorization Code + PKCE flow when configured.
 */
export function GoogleSignInButton({
  onSignedIn,
  disabled = false,
  intent = "login",
}: {
  onSignedIn: () => void;
  disabled?: boolean;
  intent?: "login" | "register";
}) {
  const { refresh } = useSession();
  const [configured, setConfigured] = useState(GOOGLE_SIGN_IN_CONFIGURED);
  const [status, setStatus] = useState<GoogleSignInStatus>({ phase: "idle" });
  const busy = status.phase === "starting" || status.phase === "completing";

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const oauthOutcome = parseGoogleOAuthErrorParam(params.get("google_error"));
    if (oauthOutcome) {
      setStatus({ phase: "done", outcome: oauthOutcome });
    }
    if (API_MODE !== "real") return;
    let active = true;
    void checkGoogleSignInConfigured(API_BASE_URL).then((ok) => {
      if (active) setConfigured(ok);
    });
    return () => {
      active = false;
    };
  }, []);

  async function onClick() {
    if (busy) return;
    if (API_MODE === "real" && configured && typeof window !== "undefined") {
      setStatus({ phase: "starting" });
      window.location.assign(`${API_BASE_URL}/auth/google?intent=${intent}`);
      return;
    }
    setStatus({ phase: "starting" });
    try {
      const outcome = await startGoogleSignIn();
      if (outcome.kind === "signed_in") {
        setStatus({ phase: "completing" });
        await refresh();
        onSignedIn();
        return;
      }
      setStatus({ phase: "done", outcome });
    } catch {
      setStatus({ phase: "done", outcome: { kind: "failed", reason: "unknown" } });
    }
  }

  const notice = status.phase === "done" ? googleSignInNotice(status.outcome) : null;

  return (
    <div>
      <button
        type="button"
        onClick={() => void onClick()}
        disabled={disabled || busy}
        aria-describedby="google-sign-in-note"
        className={cn(
          "flex h-11 w-full cursor-pointer items-center justify-center gap-2.5 rounded-md border border-google-border bg-google px-3 font-google text-sm leading-5 font-medium text-google-foreground transition-colors hover:bg-secondary/60 disabled:cursor-not-allowed disabled:opacity-60",
        )}
      >
        {busy ? <Loader2 className="size-[18px] animate-spin" aria-hidden /> : <GoogleLogo />}
        {status.phase === "starting"
          ? "Opening Google…"
          : status.phase === "completing"
            ? "Signing you in…"
            : "Continue with Google"}
      </button>

      <div id="google-sign-in-note" aria-live="polite" className="mt-2.5">
        {notice ? (
          <p
            role={notice.tone === "error" ? "alert" : "status"}
            className={cn(
              "flex gap-2 rounded-md border px-3 py-2.5 text-xs leading-relaxed",
              notice.tone === "error"
                ? "border-destructive/25 bg-destructive-soft text-destructive"
                : "border-info/25 bg-info-soft text-info",
            )}
          >
            {notice.tone === "error" ? (
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            ) : (
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            )}
            {notice.text}
          </p>
        ) : !configured ? (
          <p className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
            <span className="rounded-[5px] border border-dashed border-input px-1.5 py-0.5 font-medium">
              Not yet configured
            </span>
            Use your email and password for now.
          </p>
        ) : null}
      </div>
    </div>
  );
}
