import { ServerCrash } from "lucide-react";
import { BrandMark, Wordmark } from "@/components/layout/Brand";
import { api } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { LoginForm } from "./LoginForm";

export function LoginScreen({ onSignedIn }: { onSignedIn: () => void }) {
  // H1: tell the user up front when the service is down instead of failing on submit.
  const health = useAsync((signal) => api.system.health({ signal }), []);

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-primary p-12 text-primary-foreground lg:flex">
        <div className="flex items-center gap-3">
          <BrandMark className="size-9 [&_rect:first-child]:fill-primary-foreground [&_path]:fill-primary" />
          <Wordmark className="text-2xl" />
        </div>
        <div className="max-w-md">
          <p className="font-serif text-4xl leading-[1.15] font-medium">
            Every clause accounted for. Every change attributable.
          </p>
          <div aria-hidden className="mt-8 h-px w-16 bg-brass" />
          <p className="mt-6 text-sm leading-relaxed text-primary-foreground/75">
            Case files, collaborative drafting, evidence review and partner approvals in one
            workspace.
          </p>
        </div>
        <p className="text-xs text-primary-foreground/60">
          Access is limited to the cases you are a member of.
        </p>
      </aside>

      <main className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-10 flex items-center gap-3 lg:hidden">
            <BrandMark />
            <Wordmark />
          </div>
          <h1 className="text-3xl font-semibold">Sign in</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Use your firm email address and password.
          </p>

          {health.status === "error" ? (
            <div
              role="alert"
              className="mt-6 flex gap-2.5 rounded-md border border-warning/25 bg-warning-soft px-3.5 py-3 text-sm text-warning"
            >
              <ServerCrash className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>The service is not responding right now. Signing in may fail until it is back.</p>
            </div>
          ) : null}

          <div className="mt-8">
            <LoginForm onSignedIn={onSignedIn} />
          </div>
        </div>
      </main>
    </div>
  );
}
