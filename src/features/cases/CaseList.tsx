import { ChevronRight } from "lucide-react";
import { CaseStatusBadge, RestrictedBadge, RoleBadge } from "@/components/data/badges";
import { AppLink } from "@/components/nav/AppLink";
import type { CaseSummary } from "@/lib/api";

/** Cases as a register: reference, name and client, then status and the caller's role. */
export function CaseList({ cases }: { cases: CaseSummary[] }) {
  return (
    <ul className="divide-y">
      {cases.map((item) => (
        <li key={item.id}>
          <AppLink
            dest={{ to: "case", caseId: item.id, tab: "workspace" }}
            className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-2 px-4 py-3.5 transition-colors hover:bg-accent/40 md:grid-cols-[9.5rem_minmax(0,1fr)_auto_auto]"
          >
            <span className="order-2 col-span-2 truncate font-mono text-xs text-muted-foreground md:order-none md:col-span-1">
              {item.external_ref}
            </span>
            <span className="order-1 min-w-0 md:order-none">
              <span className="block truncate font-serif text-lg leading-snug font-medium text-foreground group-hover:text-primary">
                {item.name}
              </span>
              <span className="mt-0.5 block truncate text-sm text-muted-foreground">
                {item.client_name}
              </span>
            </span>
            <span className="order-3 col-span-2 flex flex-wrap items-center gap-2 md:order-none md:col-span-1 md:justify-end">
              {item.restricted ? <RestrictedBadge /> : null}
              <CaseStatusBadge status={item.status} />
              <RoleBadge role={item.my_role} />
            </span>
            <ChevronRight
              aria-hidden
              className="order-1 size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 md:order-none"
            />
          </AppLink>
        </li>
      ))}
    </ul>
  );
}
