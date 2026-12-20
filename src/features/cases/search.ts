import type { CaseSummary } from "@/lib/api";

/**
 * Narrows the cases already loaded on the dashboard by name, reference or client.
 * Nothing is asked of the server: C1 has no search parameter.
 */
export function filterCases<T extends Pick<CaseSummary, "name" | "external_ref" | "client_name">>(cases: readonly T[], query: string): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return [...cases];
  return cases.filter((item) => [item.name, item.external_ref, item.client_name].some((value) => value.toLowerCase().includes(term)));
}
