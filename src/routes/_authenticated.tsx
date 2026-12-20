import { Outlet, createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { ErrorState, FullPageLoader } from "@/components/feedback/states";
import { AppShell } from "@/components/layout/AppShell";
import { useSession } from "@/features/auth/session";

// Route guard. The session is an HttpOnly cookie, so whether someone is signed in is
// known only from GET /auth/me, which the session provider calls in the browser.
export const Route = createFileRoute("/_authenticated")({
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { state, refresh } = useSession();
  const router = useRouter();
  const signedOut = state.status === "unauthenticated";
  const byUser = state.status === "unauthenticated" && state.byUser;

  // Signed out (or the session ended): go to the sign-in screen and remember where to return.
  useEffect(() => {
    if (!signedOut) return;
    const href = router.state.location.href;
    void router.navigate({
      to: "/login",
      // After an explicit sign-out the next person should not land on the last page viewed.
      search: byUser || href === "/dashboard" ? {} : { redirect: href },
      replace: true,
    });
  }, [signedOut, byUser, router]);

  if (state.status === "loading" || state.status === "unauthenticated") return <FullPageLoader />;
  if (state.status === "error") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <ErrorState
          error={state.error}
          onRetry={() => void refresh()}
          title="Vaidh could not start"
        />
      </div>
    );
  }
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}
