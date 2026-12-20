import type { CaseRole, FirmRole, Money } from "@/lib/api/types";

/** Money arrives in minor units (API contracts §1.1): 300000000 INR → "INR 3,000,000". */
export function formatMoney(money: Money): string {
  const major = money.amount_minor / 100;
  const digits = Number.isInteger(major) ? 0 : 2;
  return `${money.currency} ${major.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** ISO-8601 UTC timestamp → the reader's local date and time. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const CASE_ROLE_LABEL: Record<CaseRole, string> = {
  partner: "Partner",
  editor: "Editor",
  reviewer: "Reviewer",
};

const FIRM_ROLE_LABEL: Record<FirmRole, string> = {
  partner: "Firm partner",
  member: "Firm member",
  guest: "Guest",
};

export const caseRoleLabel = (role: CaseRole): string => CASE_ROLE_LABEL[role];
export const firmRoleLabel = (role: FirmRole): string => FIRM_ROLE_LABEL[role];

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return (first + last).toUpperCase();
}
