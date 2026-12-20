/**
 * Sample notifications. Entirely made up: the API contracts have no notification endpoints,
 * so these records exist only to show the screens. They follow the sample story (June 2026),
 * are kept in memory, and their read marks are lost on reload. Nothing is delivered anywhere.
 */
import type { Uuid } from "@/lib/api/types";
import type { AppNotification, NotificationsSource } from "@/lib/notifications/types";
import {
  BR_ARJUN,
  CASE_ACQ,
  DOC_AGR,
  EV_E10,
  RV_1,
  RV_2,
  U_ARJUN,
  U_KABIR,
  U_MAYA,
  U_NISHA,
} from "./fixtures";

type Seed = Omit<AppNotification, "read" | "case_name"> & { to: Uuid; read: boolean };

const CASE_NAME = "Sahyadri acquisition";
const review = (reviewId: Uuid) => ({ type: "review", caseId: CASE_ACQ, documentId: DOC_AGR, reviewId }) as const;
const draft = { type: "document", caseId: CASE_ACQ, documentId: DOC_AGR, branchId: BR_ARJUN } as const;

const seeds: readonly Seed[] = [
  {
    id: "n-maya-1",
    to: U_MAYA,
    kind: "review",
    title: "Arjun Rao asked for a review",
    body: "“Agreed liability clause into main” is ready for partner review.",
    created_at: "2026-06-22T08:20:00Z",
    read: false,
    target: review(RV_2),
  },
  {
    id: "n-maya-2",
    to: U_MAYA,
    kind: "approval",
    title: "Your approval no longer applies",
    body: "“Liability cap and wording”: the source draft was saved again after you approved it.",
    created_at: "2026-06-22T05:40:00Z",
    read: true,
    target: review(RV_1),
  },
  {
    id: "n-maya-3",
    to: U_MAYA,
    kind: "comment",
    title: "Kabir Das commented on the acquisition agreement",
    body: "A comment on the liability clause in arjun-liability-cap.",
    created_at: "2026-06-21T08:10:00Z",
    read: true,
    target: draft,
  },
  {
    id: "n-maya-4",
    to: U_MAYA,
    kind: "evidence",
    title: "Arjun Rao corrected an evidence value",
    body: "Liability cap has a new corrected value waiting for partner approval.",
    created_at: "2026-06-19T10:05:00Z",
    read: false,
    target: { type: "evidence", caseId: CASE_ACQ, entryId: EV_E10 },
  },
  {
    id: "n-maya-5",
    to: U_MAYA,
    kind: "access",
    title: "Kabir Das accepted the invitation",
    body: "Kabir Das joined the case as a reviewer.",
    created_at: "2026-06-19T04:45:00Z",
    read: true,
    target: { type: "members", caseId: CASE_ACQ },
  },
  {
    id: "n-arjun-1",
    to: U_ARJUN,
    kind: "merge",
    title: "Maya Sen merged a review",
    body: "“Liability cap and wording” was merged into arjun-liability-cap.",
    created_at: "2026-06-22T07:00:00Z",
    read: false,
    target: review(RV_1),
  },
  {
    id: "n-arjun-2",
    to: U_ARJUN,
    kind: "approval",
    title: "Maya Sen approved a review",
    body: "“Liability cap and wording” was approved.",
    created_at: "2026-06-22T06:20:00Z",
    read: true,
    target: review(RV_1),
  },
  {
    id: "n-arjun-3",
    to: U_ARJUN,
    kind: "comment",
    title: "Kabir Das commented on your draft",
    body: "A comment on the liability clause in arjun-liability-cap.",
    created_at: "2026-06-21T08:10:00Z",
    read: false,
    target: draft,
  },
  {
    id: "n-nisha-1",
    to: U_NISHA,
    kind: "merge",
    title: "Your changes were merged",
    body: "nisha-liability-wording was merged into arjun-liability-cap by Maya Sen.",
    created_at: "2026-06-22T07:00:00Z",
    read: false,
    target: review(RV_1),
  },
  {
    id: "n-nisha-2",
    to: U_NISHA,
    kind: "approval",
    title: "Maya Sen approved a review",
    body: "“Liability cap and wording” was approved.",
    created_at: "2026-06-22T06:20:00Z",
    read: true,
    target: review(RV_1),
  },
  {
    id: "n-kabir-1",
    to: U_KABIR,
    kind: "review",
    title: "A review is open for comments",
    body: "“Agreed liability clause into main” was sent for review by Arjun Rao.",
    created_at: "2026-06-22T08:20:00Z",
    read: false,
    target: review(RV_2),
  },
  {
    id: "n-kabir-2",
    to: U_KABIR,
    kind: "comment",
    title: "Maya Sen replied to your comment",
    body: "A reply on the liability clause in arjun-liability-cap.",
    created_at: "2026-06-21T09:02:00Z",
    read: false,
    target: draft,
  },
  {
    id: "n-kabir-3",
    to: U_KABIR,
    kind: "access",
    title: "You joined Sahyadri acquisition",
    body: "You have access to this case as a reviewer.",
    created_at: "2026-06-19T04:45:00Z",
    read: true,
    target: { type: "case", caseId: CASE_ACQ },
  },
];

/** Read marks made in this page session, per person. */
let readMarks: Map<Uuid, Set<string>> | null = null;
let latencyMs = 220;

function marksOf(userId: Uuid): Set<string> {
  readMarks ??= new Map();
  let marks = readMarks.get(userId);
  if (!marks) {
    marks = new Set();
    readMarks.set(userId, marks);
  }
  return marks;
}

const wait = () => new Promise<void>((resolve) => setTimeout(resolve, latencyMs));

/** Tests: forget every read mark. */
export function resetSampleNotifications(options: { latencyMs?: number } = {}): void {
  readMarks = null;
  if (options.latencyMs !== undefined) latencyMs = options.latencyMs;
}

export const sampleNotifications: NotificationsSource = {
  available: true,
  async list(userId) {
    await wait();
    const marks = marksOf(userId);
    return seeds
      .filter((seed) => seed.to === userId)
      .map(({ to: _to, ...rest }) => ({ ...rest, case_name: CASE_NAME, read: rest.read || marks.has(rest.id) }))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  },
  async markRead(userId, id) {
    await wait();
    if (seeds.some((seed) => seed.id === id && seed.to === userId)) marksOf(userId).add(id);
  },
  async markAllRead(userId) {
    await wait();
    const marks = marksOf(userId);
    for (const seed of seeds) if (seed.to === userId) marks.add(seed.id);
  },
};
