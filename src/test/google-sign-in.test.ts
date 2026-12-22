import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkGoogleSignInConfigured,
  GOOGLE_SIGN_IN_CONFIGURED,
  googleSignInNotice,
  parseGoogleOAuthErrorParam,
  startGoogleSignIn,
} from "@/features/auth/googleSignIn";

describe("Google sign-in configuration and error handling", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is marked as not configured by default without backend status check", async () => {
    expect(GOOGLE_SIGN_IN_CONFIGURED).toBe(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await startGoogleSignIn()).toEqual({ kind: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("queries the configured backend status endpoint with credentials included", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ configured: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const ok = await checkGoogleSignInConfigured("https://vaidh-legal-workspace.onrender.com/api/v1");
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://vaidh-legal-workspace.onrender.com/api/v1/auth/google/status",
      { credentials: "include" },
    );
  });

  it("parses safe OAuth error codes and handles notices correctly", () => {
    expect(parseGoogleOAuthErrorParam("cancelled")).toEqual({ kind: "cancelled" });
    expect(parseGoogleOAuthErrorParam("no_account")).toEqual({
      kind: "failed",
      reason: "no_account",
    });
    expect(parseGoogleOAuthErrorParam("account_exists_password")).toEqual({
      kind: "failed",
      reason: "account_exists_password",
    });
    expect(parseGoogleOAuthErrorParam("account_disabled")).toEqual({
      kind: "failed",
      reason: "account_disabled",
    });
    expect(parseGoogleOAuthErrorParam("unexpected_garbage")).toEqual({
      kind: "failed",
      reason: "unknown",
    });
    expect(googleSignInNotice({ kind: "cancelled" }).tone).toBe("info");
    expect(googleSignInNotice({ kind: "not_configured" }).tone).toBe("info");
    expect(googleSignInNotice({ kind: "failed", reason: "no_account" }).tone).toBe("error");
    expect(googleSignInNotice({ kind: "failed", reason: "account_exists_password" }).tone).toBe(
      "error",
    );
  });
});
