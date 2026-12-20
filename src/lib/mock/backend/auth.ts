import type { AuthApi } from "@/lib/api/contract";
import { setCsrfToken } from "@/lib/api/csrf";
import type { FirmRef, UserRef } from "@/lib/api/types";
import { MOCK_PASSWORD, type UserRecord } from "../fixtures";
import {
  clearCsrf,
  delay,
  fail,
  firmOf,
  getState,
  issueCsrf,
  requireCsrf,
  requireUser,
  writeSession,
} from "./state";

function userRef(user: UserRecord): UserRef {
  return { id: user.id, display_name: user.display_name, email: user.email };
}

function firmRef(user: UserRecord): FirmRef {
  const firm = firmOf(user);
  return { id: firm.id, name: firm.name, firm_role: user.firm_role };
}

export const mockAuthApi: AuthApi = {
  async login(body, options) {
    await delay(options?.signal);
    const s = getState();
    const email = body.email.trim().toLowerCase();
    const user = s.users.find((u) => u.email === email && u.status === "active");
    // Identical for an unknown email and a wrong password (§1.8).
    if (!user || body.password !== (s.passwords.get(user.id) ?? MOCK_PASSWORD)) {
      fail(401, "invalid_credentials", "Email or password is incorrect.");
    }
    // Login rotates any earlier session.
    clearCsrf();
    writeSession(user.id);
    const csrf_token = issueCsrf();
    setCsrfToken(csrf_token);
    return { user: userRef(user), firm: firmRef(user), csrf_token };
  },

  async logout(options) {
    await delay(options?.signal);
    requireUser();
    requireCsrf();
    writeSession(null);
    clearCsrf();
    setCsrfToken(null);
  },

  async me(options) {
    await delay(options?.signal);
    const user = requireUser();
    const s = getState();
    const csrf_token = issueCsrf();
    setCsrfToken(csrf_token);
    const case_memberships = s.memberships
      .filter((m) => m.user_id === user.id && m.status === "active")
      .flatMap((m) => {
        const c = s.cases.find((x) => x.id === m.case_id);
        return c
          ? [
              {
                id: m.id,
                case_id: c.id,
                case_name: c.name,
                external_ref: c.external_ref,
                role: m.role,
                membership_version: m.membership_version,
              },
            ]
          : [];
      });
    return { user: userRef(user), firm: firmRef(user), csrf_token, case_memberships };
  },
};
