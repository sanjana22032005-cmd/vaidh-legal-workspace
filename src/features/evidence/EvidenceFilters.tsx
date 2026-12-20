import { FilterSelect } from "@/components/forms/FilterSelect";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_KEYS, fieldLabel, type ApprovalFilter, type EvidenceFilters as Filters, type EvidenceStatusFilter } from "./model";


const STATUS_OPTIONS: { value: EvidenceStatusFilter; label: string }[] = [
  { value: "current", label: "Current entries" },
  { value: "extracted", label: "Extracted from files" },
  { value: "correction", label: "Corrections" },
  { value: "superseded", label: "Replaced by a correction" },
  { value: "attention", label: "Needs attention" },
];

const APPROVAL_OPTIONS: { value: ApprovalFilter; label: string }[] = [
  { value: "approved", label: "Approved" },
  { value: "pending", label: "Awaiting approval" },
];

/** Search and filters for the evidence table. Everything filters what E1 returned; nothing is refetched. */
export function EvidenceFilters({
  filters,
  onChange,
  sources,
  people,
}: {
  filters: Filters;
  onChange: (next: Filters) => void;
  sources: { value: string; label: string }[];
  people: { value: string; label: string }[];
}) {
  const set = <K extends keyof Filters>(key: K, value: Filters[K] | undefined) => {
    const next = { ...filters };
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
    onChange(next);
  };
  const active = Object.keys(filters).length > 0;

  return (
    <section aria-label="Filter evidence" className="panel p-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="evidence-search" className="text-xs text-muted-foreground">
            Search
          </Label>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              id="evidence-search"
              type="search"
              value={filters.q ?? ""}
              onChange={(event) => set("q", event.target.value)}
              placeholder="Value, quoted text, file or person"
              className="bg-paper pl-9"
            />
          </div>
        </div>
        <FilterSelect
          id="evidence-field"
          label="Field"
          value={filters.field}
          onChange={(value) => set("field", value)}
          allLabel="All fields"
          options={FIELD_KEYS.map((key) => ({ value: key, label: fieldLabel(key) }))}
        />
        <FilterSelect
          id="evidence-status"
          label="Status"
          value={filters.status}
          onChange={(value) => set("status", value as EvidenceStatusFilter | undefined)}
          allLabel="Any status"
          options={STATUS_OPTIONS}
        />
        <FilterSelect
          id="evidence-approval"
          label="Approval"
          value={filters.approval}
          onChange={(value) => set("approval", value as ApprovalFilter | undefined)}
          allLabel="Any approval state"
          options={APPROVAL_OPTIONS}
        />
        <FilterSelect
          id="evidence-source"
          label="Source file"
          value={filters.source}
          onChange={(value) => set("source", value)}
          allLabel="All files"
          options={[...sources, { value: "none", label: "No file (corrections)" }]}
        />
        <FilterSelect
          id="evidence-by"
          label="Added or approved by"
          value={filters.by}
          onChange={(value) => set("by", value)}
          allLabel="Anyone"
          options={people}
        />
        <div className="grid grid-cols-2 gap-2">
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="evidence-from" className="text-xs text-muted-foreground">
              Changed from
            </Label>
            <Input id="evidence-from" type="date" value={filters.from ?? ""} max={filters.to} onChange={(event) => set("from", event.target.value)} className="bg-paper" />
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="evidence-to" className="text-xs text-muted-foreground">
              to
            </Label>
            <Input id="evidence-to" type="date" value={filters.to ?? ""} min={filters.from} onChange={(event) => set("to", event.target.value)} className="bg-paper" />
          </div>
        </div>
      </div>
      {active ? (
        <div className="mt-3 flex justify-end">
          <Button variant="ghost" size="sm" onClick={() => onChange({})}>
            <X aria-hidden /> Clear filters
          </Button>
        </div>
      ) : null}
    </section>
  );
}
