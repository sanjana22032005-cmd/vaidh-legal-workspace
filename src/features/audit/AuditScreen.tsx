import { ChevronRight, Loader2, ScrollText, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { StatusBadge } from "@/components/data/badges";
import { InlineNotice } from "@/components/feedback/InlineNotice";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/feedback/states";
import { AppLink } from "@/components/nav/AppLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useCase } from "@/features/cases/CaseLayout";
import { api, describeError, type AuditEvent } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAsync } from "@/lib/hooks/useAsync";
import {
  ACTION_GROUPS,
  OUTCOMES,
  actorName,
  auditQuery,
  dateRangeProblem,
  detailRows,
  entityLabel,
  eventTitle,
  hasFilters,
  linkFor,
  outcomeLabel,
  outcomeTone,
  summaryLine,
  type AuditView,
} from "./model";

const ALL = "all";

function Pick({
  id,
  label,
  value,
  allLabel,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string | undefined;
  allLabel: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string | undefined) => void;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Select value={value ?? ALL} onValueChange={(next) => onChange(next === ALL ? undefined : next)}>
        <SelectTrigger id={id} className="w-full bg-paper">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{allLabel}</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function EventDetail({ event, onClose }: { event: AuditEvent | null; onClose: () => void }) {
  const link = event ? linkFor(event) : null;
  const rows = event ? detailRows(event.details) : [];
  const ids: [string, string | null][] = event
    ? [
        ["Record ID", event.id],
        [entityLabel(event.entity_type), event.entity_id],
        ["Draft", event.document_id],
        ["Branch", event.branch_id],
        ["Saved version", event.revision_id],
      ]
    : [];
  return (
    <Sheet open={event !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        {event ? (
          <>
            <SheetHeader>
              <SheetTitle>{eventTitle(event)}</SheetTitle>
              <SheetDescription>
                <span className="font-mono text-xs">{event.action}</span>
              </SheetDescription>
            </SheetHeader>
            <div className="space-y-6 px-4 pb-6">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
                <dt className="text-muted-foreground">When</dt>
                <dd>
                  <time dateTime={event.occurred_at}>{formatDateTime(event.occurred_at)}</time>
                  <span className="block font-mono text-xs text-muted-foreground">{event.occurred_at}</span>
                </dd>
                <dt className="text-muted-foreground">Who</dt>
                <dd>
                  {actorName(event)}
                  {event.actor.kind === "user" && event.actor.user.email ? (
                    <span className="block truncate text-xs text-muted-foreground">{event.actor.user.email}</span>
                  ) : null}
                  {event.actor.kind === "system" ? <span className="block text-xs text-muted-foreground">Done by Vaidh itself, not by a person.</span> : null}
                </dd>
                <dt className="text-muted-foreground">Outcome</dt>
                <dd>
                  <StatusBadge tone={outcomeTone(event.outcome)}>{outcomeLabel(event.outcome)}</StatusBadge>
                </dd>
                <dt className="text-muted-foreground">About</dt>
                <dd>{entityLabel(event.entity_type)}</dd>
              </dl>

              <section aria-labelledby="audit-refs">
                <h3 id="audit-refs" className="eyebrow">
                  References
                </h3>
                <dl className="mt-2 divide-y rounded-md border text-sm">
                  {ids
                    .filter(([, value]) => value)
                    .map(([label, value], index) => (
                      <div key={`${label}-${index}`} className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3 px-3 py-2">
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="font-mono text-xs break-all">{value}</dd>
                      </div>
                    ))}
                </dl>
              </section>

              <section aria-labelledby="audit-details">
                <h3 id="audit-details" className="eyebrow">
                  Details
                </h3>
                {rows.length === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">No further details were recorded.</p>
                ) : (
                  <dl className="mt-2 divide-y rounded-md border text-sm">
                    {rows.map((row) => (
                      <div key={row.key} className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3 px-3 py-2">
                        <dt className="text-muted-foreground">{row.label}</dt>
                        <dd className="font-mono text-xs break-all">{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  The log records identifiers, versions, counts and reason codes. It never holds document text.
                </p>
              </section>

              {link ? (
                <Button asChild variant="outline">
                  <AppLink dest={link.dest}>
                    {link.label} <ChevronRight aria-hidden />
                  </AppLink>
                </Button>
              ) : null}
              <p className="text-xs text-muted-foreground">This record cannot be changed or removed.</p>
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

/**
 * AU1 · GET /cases/{case_id}/audit. Read-only: the log is append-only on the server and
 * this screen offers nothing that edits or deletes a record.
 */
export function AuditScreen({ view, onViewChange }: { view: AuditView; onViewChange: (view: AuditView) => void }) {
  const { detail } = useCase();
  const caseId = detail.id;
  const rangeProblem = dateRangeProblem(view);
  const key = JSON.stringify(view);

  const first = useAsync((signal) => api.audit.list(caseId, auditQuery(view), { signal }), [caseId, key]);
  // People to filter by: the case's members, past and present (M1).
  const people = useAsync((signal) => api.members.list(caseId, { signal }), [caseId]);

  const [more, setMore] = useState<{ key: string; items: AuditEvent[]; cursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [selected, setSelected] = useState<AuditEvent | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    generation.current++;
    setMore(null);
    setMoreError(null);
    setLoadingMore(false);
  }, [caseId, key]);

  const extra = more?.key === key ? more : null;
  const items = first.status === "success" ? [...first.data.items, ...(extra?.items ?? [])] : [];
  const cursor = first.status === "success" ? (extra ? extra.cursor : first.data.next_cursor) : null;

  async function loadMore() {
    if (!cursor || loadingMore) return;
    const mine = generation.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await api.audit.list(caseId, auditQuery(view, cursor));
      if (mine !== generation.current) return;
      setMore({ key, items: [...(extra?.items ?? []), ...page.items], cursor: page.next_cursor });
    } catch (error) {
      if (mine === generation.current) setMoreError(error);
    } finally {
      if (mine === generation.current) setLoadingMore(false);
    }
  }

  const set = (patch: Partial<Record<keyof AuditView, string | undefined>>) => {
    const next: AuditView = { ...view };
    for (const [name, value] of Object.entries(patch) as [keyof AuditView, string | undefined][]) {
      if (value) next[name] = value;
      else delete next[name];
    }
    onViewChange(next);
  };

  const actorOptions =
    people.status === "success"
      ? people.data.items
          .map((member) => ({ value: member.user.id, label: member.user.display_name }))
          .sort((a, b) => a.label.localeCompare(b.label))
      : [];

  return (
    <div className="mx-auto w-full max-w-6xl px-6 py-10">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold">Audit log</h2>
          <p className="mt-1 max-w-prose text-sm leading-relaxed text-muted-foreground">
            Who did what on this case, newest first, including attempts that were refused. Records are permanent: nothing here
            can be edited or deleted.
          </p>
        </div>
        <StatusBadge>Read-only</StatusBadge>
      </div>

      <form
        aria-label="Filter the audit log"
        onSubmit={(event) => event.preventDefault()}
        className="mt-6 grid gap-3 rounded-lg border bg-paper p-4 shadow-sheet sm:grid-cols-2 lg:grid-cols-5"
      >
        <Pick
          id="audit-action"
          label="Action"
          value={view.action}
          allLabel="All actions"
          options={ACTION_GROUPS.map((group) => ({ value: group.prefix, label: group.label }))}
          onChange={(action) => set({ action })}
        />
        <Pick id="audit-actor" label="Person" value={view.actor} allLabel="Everyone" options={actorOptions} onChange={(actor) => set({ actor })} />
        <Pick id="audit-outcome" label="Outcome" value={view.outcome} allLabel="Any outcome" options={OUTCOMES} onChange={(outcome) => set({ outcome })} />
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="audit-from" className="text-xs text-muted-foreground">
            From
          </Label>
          <Input id="audit-from" type="date" className="bg-paper" value={view.from ?? ""} max={view.to} onChange={(event) => set({ from: event.target.value })} />
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="audit-to" className="text-xs text-muted-foreground">
            To
          </Label>
          <Input id="audit-to" type="date" className="bg-paper" value={view.to ?? ""} min={view.from} onChange={(event) => set({ to: event.target.value })} />
        </div>
        {hasFilters(view) ? (
          <div className="sm:col-span-2 lg:col-span-5">
            <Button type="button" variant="ghost" size="sm" onClick={() => onViewChange({})}>
              <X aria-hidden /> Clear filters
            </Button>
          </div>
        ) : null}
      </form>
      {rangeProblem ? <InlineNotice className="mt-4">{rangeProblem}</InlineNotice> : null}

      <div className="mt-5 overflow-hidden rounded-lg border bg-paper shadow-sheet">
        {first.status === "loading" ? (
          <ListSkeleton rows={6} />
        ) : first.status === "error" ? (
          <ErrorState error={first.error} onRetry={first.refetch} title="The audit log could not be loaded" />
        ) : items.length === 0 ? (
          <EmptyState icon={<ScrollText className="size-5" aria-hidden />} title={hasFilters(view) ? "No records match these filters" : "Nothing has been recorded yet"}>
            {hasFilters(view) ? "Widen the date range or clear a filter to see more." : "Activity on this case will appear here as it happens."}
          </EmptyState>
        ) : (
          <ol aria-label="Audit records" className="divide-y">
            {items.map((event) => {
              const line = summaryLine(event);
              return (
                <li key={event.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(event)}
                    aria-label={`${eventTitle(event)} by ${actorName(event)}, ${formatDateTime(event.occurred_at)}. Show details`}
                    className="grid w-full gap-x-4 gap-y-1 px-5 py-3.5 text-left transition-colors hover:bg-accent/40 md:grid-cols-[11rem_minmax(0,1fr)_10rem_13rem] md:items-center"
                  >
                    <time dateTime={event.occurred_at} className="text-sm text-muted-foreground tabular-nums">
                      {formatDateTime(event.occurred_at)}
                    </time>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{eventTitle(event)}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {entityLabel(event.entity_type)}
                        {line ? ` · ${line}` : ""}
                      </span>
                    </span>
                    <span className="min-w-0 truncate text-sm">{actorName(event)}</span>
                    <span className="flex items-center gap-2 md:justify-end">
                      <StatusBadge tone={outcomeTone(event.outcome)}>{outcomeLabel(event.outcome)}</StatusBadge>
                      <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {first.status === "success" && items.length > 0 ? (
        <div className="mt-4 flex flex-col items-center gap-2">
          <p role="status" className="text-xs text-muted-foreground">
            Showing {items.length} {items.length === 1 ? "record" : "records"}
            {cursor ? "" : ": that is all of them"}.
          </p>
          {moreError ? <InlineNotice>{describeError(moreError).message}</InlineNotice> : null}
          {cursor ? (
            <Button variant="outline" disabled={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {loadingMore ? "Loading…" : "Show older records"}
            </Button>
          ) : null}
        </div>
      ) : null}

      <EventDetail event={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
