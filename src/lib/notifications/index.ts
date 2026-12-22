/**
 * Picks where notifications come from: persistent PostgreSQL endpoints in real mode,
 * or in-memory fixtures in mock mode.
 * Besides lib/api/index.ts, this is the only file that imports from lib/mock.
 */
import { API_MODE } from "@/lib/api/config";
import { sampleNotifications } from "@/lib/mock/notifications";
import { realNotifications } from "./real";
import type { NotificationsSource } from "./types";

export const notifications: NotificationsSource =
  API_MODE === "real" ? realNotifications : { ...sampleNotifications, isSample: true };

export type * from "./types";
export { NOTIFICATION_KINDS } from "./types";
