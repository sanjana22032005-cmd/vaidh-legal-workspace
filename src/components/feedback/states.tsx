import { AlertTriangle, FileQuestion, Loader2, LockKeyhole, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { describeError } from "@/lib/api";
import { cn } from "@/lib/utils";

function Frame({
  icon,
  title,
  children,
  actions,
  className,
  role,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  role?: "alert" | "status";
}) {
  return (
    <div
      role={role}
      className={cn(
        "mx-auto flex max-w-md flex-col items-center px-6 py-14 text-center",
        className,
      )}
    >
      <div className="flex size-11 items-center justify-center rounded-full border bg-paper text-muted-foreground">
        {icon}
      </div>
      <h2 className="mt-4 text-xl font-semibold text-foreground">{title}</h2>
      {children ? (
        <div className="mt-2 text-sm leading-relaxed text-muted-foreground">{children}</div>
      ) : null}
      {actions ? <div className="mt-6 flex flex-wrap justify-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Nothing to show yet, with the next action when there is one. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <Frame
      icon={icon ?? <FileQuestion className="size-5" aria-hidden />}
      title={title}
      actions={action}
      {...(className ? { className } : {})}
    >
      {children}
    </Frame>
  );
}

/** A failed load. Shows the plain-language message and the request ID for support. */
export function ErrorState({
  error,
  onRetry,
  title = "This could not be loaded",
  className,
}: {
  error: unknown;
  onRetry?: () => void;
  title?: string;
  className?: string;
}) {
  const { message, requestId } = describeError(error);
  return (
    <Frame
      role="alert"
      icon={<AlertTriangle className="size-5 text-destructive" aria-hidden />}
      title={title}
      {...(className ? { className } : {})}
      actions={
        onRetry ? (
          <Button variant="outline" onClick={onRetry}>
            <RotateCw aria-hidden /> Try again
          </Button>
        ) : undefined
      }
    >
      <p>{message}</p>
      {requestId ? (
        <p className="mt-3 font-mono text-xs text-muted-foreground/80">Request ID {requestId}</p>
      ) : null}
    </Frame>
  );
}

/**
 * One screen for every 404, including case-scoped ones. A case you are not a member of
 * is indistinguishable from one that does not exist, so this never says "access denied".
 */
export function NotFoundScreen({ className }: { className?: string }) {
  return (
    <Frame
      icon={<FileQuestion className="size-5" aria-hidden />}
      title="Not found"
      {...(className ? { className } : {})}
      actions={
        <Button asChild>
          <AppLink dest={{ to: "dashboard" }}>Back to cases</AppLink>
        </Button>
      }
    >
      <p>This page does not exist, or the link is no longer valid.</p>
    </Frame>
  );
}

/** A member of the case who lacks one permission. Names the permission that is missing. */
export function PermissionNotice({
  permission,
  children,
  className,
}: {
  permission: string | null;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <Frame
      role="alert"
      icon={<LockKeyhole className="size-5" aria-hidden />}
      title="Your role does not include this"
      {...(className ? { className } : {})}
    >
      <p>{children ?? "A partner on this case can change your role if you need access."}</p>
      {permission ? (
        <p className="mt-3 text-xs">
          Missing permission{" "}
          <code className="rounded border bg-paper px-1.5 py-0.5 font-mono text-foreground">
            {permission}
          </code>
        </p>
      ) : null}
    </Frame>
  );
}

export function FullPageLoader({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {label}…
      </div>
    </div>
  );
}

/** Placeholder rows while a list loads. */
export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="divide-y">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-6 px-5 py-5">
          <Skeleton className="h-4 w-24" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="h-3.5 w-1/2" />
          </div>
          <Skeleton className="h-6 w-20" />
        </div>
      ))}
    </div>
  );
}
