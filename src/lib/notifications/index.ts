/**
 * Picks where notifications come from. With the sample services they are sample records;
 * against the real backend there is no source at all, and the screens say so.
 * Besides lib/api/index.ts, this is the only file that imports from lib/mock.
 */
import { API_MODE } from "@/lib/api/config";
import { sampleNotifications } from "@/lib/mock/notifications";
import type { NotificationsSource } from "./types";

const unavailable: NotificationsSource = {
  available: false,
  list: async () => [],
  markRead: async () => {},
  markAllRead: async () => {},
};

export const notifications: NotificationsSource = API_MODE === "real" ? unavailable : sampleNotifications;

export type * from "./types";
export { NOTIFICATION_KINDS } from "./types";
