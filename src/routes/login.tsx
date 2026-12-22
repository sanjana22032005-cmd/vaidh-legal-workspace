import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";
import { FullPageLoader } from "@/components/feedback/states";
import { LoginScreen } from "@/features/auth/LoginScreen";
import { useSession } from "@/features/auth/session";
import { pageHead } from "@/lib/head";

/** Only same-site paths are accepted as a place to return to after signing in. */
function safeRedirect(value: unknown): string | undefined {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//")
    ? value
    : undefined;
}

export const Route = createFileRoute("/login")({
  validateSearch: (search): { redirect?: string; google_error?: string } => {
    const out: { redirect?: string; google_error?: string } = {};
    const redirect = safeRedirect(search["redirect"]);
    if (redirect) out.redirect = redirect;
    if (typeof search["google_error"] === "string") {
      out.google_error = search["google_error"];
    }
    return out;
  },
  head: () => pageHead("Sign in", "Sign in to your firm's Vaidh workspace."),
  component: LoginPage,
});

function LoginPage() {
  const { state } = useSession();
  const { redirect } = Route.useSearch();
  const router = useRouter();

  const leave = useCallback(() => {
    if (redirect) router.history.replace(redirect);
    else void router.navigate({ to: "/dashboard", replace: true });
  }, [redirect, router]);

  // Already signed in (or just signed in): there is nothing to do here.
  useEffect(() => {
    if (state.status === "authenticated") leave();
  }, [state.status, leave]);

  if (state.status === "loading" || state.status === "authenticated") return <FullPageLoader />;
  return <LoginScreen onSignedIn={leave} />;
}
