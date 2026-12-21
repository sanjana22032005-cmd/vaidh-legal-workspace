import { describe, expect, it } from "vitest";
import { captureFrontendException, scrubFrontendEventData } from "@/lib/monitoring";

describe("frontend Sentry monitoring scrubbing & safety", () => {
  it("redacts sensitive keys and inline secret/PII patterns while preserving safe diagnostics", () => {
    const dirty = {
      password: "secret",
      gemini_api_key: "AIzaFakeKey1234567890123456",
      code_verifier: "pkce-secret",
      google_sub: "google-sub-id",
      selection_text: "Confidential legal clause",
      safe_check: "ok",
      message:
        "Err AIzaFakeKey1234567890123456 " +
        "https://abcdef1234567890abcdef1234567890@o123.ingest.de.sentry.io/456 " +
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature " +
        "$argon2id$v=19$m=65536,t=3,p=4$salt$hash " +
        "client@firm.example",
    };

    const clean = scrubFrontendEventData(dirty) as Record<string, string>;
    expect(clean["password"]).toBe("[Filtered]");
    expect(clean["gemini_api_key"]).toBe("[Filtered]");
    expect(clean["code_verifier"]).toBe("[Filtered]");
    expect(clean["google_sub"]).toBe("[Filtered]");
    expect(clean["selection_text"]).toBe("[Filtered]");
    expect(clean["safe_check"]).toBe("ok");
    for (const tok of [
      "AIzaFake",
      "ingest.de.sentry.io",
      "eyJhbGci",
      "$argon2id$",
      "client@firm.example",
    ]) {
      expect(clean["message"]).not.toContain(tok);
    }
  });

  it("no-ops cleanly when Sentry has not been initialized", () => {
    expect(captureFrontendException(new Error("safe test"), { safe: true })).toBeUndefined();
  });
});
