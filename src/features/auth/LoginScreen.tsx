import { FileText, GitBranch, ServerCrash, ShieldCheck } from "lucide-react";
import { BrandMark, Wordmark } from "@/components/layout/Brand";
import { api } from "@/lib/api";
import { useAsync } from "@/lib/hooks/useAsync";
import { LoginForm } from "./LoginForm";

export function LoginScreen({ onSignedIn }: { onSignedIn: () => void }) {
  // H1: tell the user up front when the service is down instead of failing on submit.
  const health = useAsync((signal) => api.system.health({ signal }), []);

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-sidebar p-12 text-sidebar-foreground lg:flex">
        <div className="flex items-center gap-3">
          <BrandMark tone="inverse" className="size-9" />
          <Wordmark className="text-2xl text-sidebar-accent-foreground" />
        </div>
        <div className="max-w-md">
          <p className="eyebrow text-sidebar-muted">Legal workspace</p>
          <p className="mt-4 font-serif text-[2.125rem] leading-[1.18] font-medium text-sidebar-accent-foreground">
            Every clause accounted for. Every change attributable.
          </p>
          <div aria-hidden className="mt-7 h-px w-16 bg-brass" />
          <ul className="mt-7 space-y-3 text-sm leading-relaxed text-sidebar-foreground/85">
            <li className="flex gap-3">
              <FileText className="mt-0.5 size-4 shrink-0 text-brass" aria-hidden />
              Case files and drafts kept together, each version on record.
            </li>
            <li className="flex gap-3">
              <GitBranch className="mt-0.5 size-4 shrink-0 text-brass" aria-hidden />
              Parallel drafting on branches, reviewed before anything is merged.
            </li>
            <li className="flex gap-3">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brass" aria-hidden />
              Evidence traced to its source and approved by a partner.
            </li>
          </ul>
        </div>
        <p className="text-xs text-sidebar-muted">Access is limited to the cases you are a member of.</p>
      </aside>

      <main className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-10 flex items-center gap-3 lg:hidden">
            <BrandMark />
            <Wordmark />
          </div>
          <h1 className="text-[1.75rem] leading-tight font-semibold">Sign in to Vaidh</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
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
