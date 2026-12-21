import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";
import { FullPageLoader } from "@/components/feedback/states";
import { RegisterScreen } from "@/features/auth/RegisterScreen";
import { useSession } from "@/features/auth/session";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/register")({
  validateSearch: (search): { google_registered?: string; google_error?: string } => {
    const out: { google_registered?: string; google_error?: string } = {};
    if (typeof search["google_registered"] === "string") {
      out.google_registered = search["google_registered"];
    }
    if (typeof search["google_error"] === "string") {
      out.google_error = search["google_error"];
    }
    return out;
  },
  head: () => pageHead("Create account", "Create a new Vaidh legal workspace account."),
  component: RegisterPage,
});

function RegisterPage() {
  const { state } = useSession();
  const { google_registered } = Route.useSearch();
  const router = useRouter();

  const leave = useCallback(() => {
    void router.navigate({ to: "/dashboard", replace: true });
  }, [router]);

  useEffect(() => {
    if (state.status === "authenticated") leave();
  }, [state.status, leave]);

  if (state.status === "loading" || state.status === "authenticated") return <FullPageLoader />;
  return (
    <RegisterScreen onRegisteredWithGoogle={leave} googleRegistered={google_registered === "1"} />
  );
}
