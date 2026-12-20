import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GOOGLE_SIGN_IN_CONFIGURED,
  googleSignInNotice,
  startGoogleSignIn,
} from "@/features/auth/googleSignIn";

describe("Google sign-in before the backend flow exists", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is marked as not configured", () => {
    expect(GOOGLE_SIGN_IN_CONFIGURED).toBe(false);
  });

  it("never reports a sign-in and never contacts a server", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await startGoogleSignIn()).toEqual({ kind: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a cancelled attempt as information and a refused one as an error", () => {
    expect(googleSignInNotice({ kind: "cancelled" }).tone).toBe("info");
    expect(googleSignInNotice({ kind: "not_configured" }).tone).toBe("info");
    expect(googleSignInNotice({ kind: "failed", reason: "no_account" }).tone).toBe("error");
  });
});
