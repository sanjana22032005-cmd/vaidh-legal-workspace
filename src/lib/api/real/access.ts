import type { ActivityApi, AuditApi, InvitationsApi, MembersApi } from "../contract";
import { setCsrfToken } from "../csrf";
import { http } from "../http";
import type { ActivityEvent, AuditEvent, CreatedInvitation, Invitation, Member, Page, RedeemInvitationResponse } from "../types";

const seg = encodeURIComponent;
const members = (caseId: string) => `/cases/${seg(caseId)}/members`;
const invitations = (caseId: string) => `/cases/${seg(caseId)}/invitations`;
/** §1.5: memberships use a strong ETag holding the membership version. */
const versionTag = (version: number) => `"${version}"`;

export const realMembersApi: MembersApi = {
  async list(caseId, options) {
    const { data } = await http.get<{ items: Member[] }>(members(caseId), { ...options });
    return data;
  },
  async grant(caseId, body, options) {
    const { data } = await http.post<Member>(members(caseId), { body, ...options });
    return data;
  },
  async update(caseId, membershipId, body, { membershipVersion, ...options }) {
    const { data } = await http.patch<Member>(`${members(caseId)}/${seg(membershipId)}`, {
      body,
      ifMatch: versionTag(membershipVersion),
      ...options,
    });
    return data;
  },
  async revoke(caseId, membershipId, { membershipVersion, ...options }) {
    await http.delete<void>(`${members(caseId)}/${seg(membershipId)}`, {
      ifMatch: versionTag(membershipVersion),
      ...options,
    });
  },
};

export const realInvitationsApi: InvitationsApi = {
  async create(caseId, body, { idempotencyKey, ...options }) {
    const { data } = await http.post<CreatedInvitation>(invitations(caseId), { body, idempotencyKey, ...options });
    return data;
  },
  async list(caseId, options) {
    const { data } = await http.get<{ items: Invitation[] }>(invitations(caseId), { ...options });
    return data;
  },
  async revoke(caseId, invitationId, options) {
    await http.delete<void>(`${invitations(caseId)}/${seg(invitationId)}`, { ...options });
  },
  async redeem(body, options) {
    const { data } = await http.post<RedeemInvitationResponse>("/invitations/redeem", { body, ...options });
    // Redeeming as a new person starts a session; its CSRF token is kept in memory only.
    if (data.csrf_token) setCsrfToken(data.csrf_token);
    return data;
  },
};

export const realAuditApi: AuditApi = {
  async list(caseId, query, options) {
    const { data } = await http.get<Page<AuditEvent>>(`/cases/${seg(caseId)}/audit`, {
      query: { ...query },
      ...options,
    });
    return data;
  },
};

export const realActivityApi: ActivityApi = {
  async list(query, options) {
    const { data } = await http.get<Page<ActivityEvent>>("/activity", {
      query: { ...query },
      ...options,
    });
    return data;
  },
};
