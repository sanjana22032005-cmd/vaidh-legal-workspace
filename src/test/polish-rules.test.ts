import { describe, expect, it } from "vitest";
import { looksLikeEmail } from "@/features/auth/validation";
import { filterCases } from "@/features/cases/search";

describe("sign-in email check", () => {
  it("accepts a complete address and ignores surrounding spaces", () => {
    expect(looksLikeEmail("  maya@mehtarao.example ")).toBe(true);
  });
  it("rejects an address without a domain, an @ or with a space inside", () => {
    expect(looksLikeEmail("maya")).toBe(false);
    expect(looksLikeEmail("maya@mehtarao")).toBe(false);
    expect(looksLikeEmail("maya sen@mehtarao.example")).toBe(false);
    expect(looksLikeEmail("")).toBe(false);
  });
});

describe("dashboard case search", () => {
  const cases = [
    { name: "Sahyadri acquisition", external_ref: "A-ACQ-001", client_name: "Sahyadri Components Private Limited" },
    { name: "Restricted review", external_ref: "A-RESTRICTED-002", client_name: "Aravali Research" },
  ];
  it("matches name, reference or client, whatever the letter case", () => {
    expect(filterCases(cases, "sahyadri").map((c) => c.external_ref)).toEqual(["A-ACQ-001"]);
    expect(filterCases(cases, "a-restricted").map((c) => c.name)).toEqual(["Restricted review"]);
    expect(filterCases(cases, "ARAVALI").map((c) => c.name)).toEqual(["Restricted review"]);
  });
  it("returns every case for an empty search and none when nothing matches", () => {
    expect(filterCases(cases, "   ")).toHaveLength(2);
    expect(filterCases(cases, "zzz")).toEqual([]);
  });
});
