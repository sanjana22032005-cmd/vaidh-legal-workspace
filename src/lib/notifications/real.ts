/**
 * Real FastAPI notifications client (persistent, firm- and user-scoped in PostgreSQL).
 */
import { http } from "@/lib/api/http";
import type { AppNotification, NotificationsSource } from "./types";

interface NotificationListPayload {
  items: AppNotification[];
  unread_count: number;
  next_cursor: string | null;
}

export const realNotifications: NotificationsSource = {
  available: true,
  isSample: false,
  async list(_userId) {
    const { data } = await http.get<NotificationListPayload>("/notifications", {
      query: { limit: 100 },
    });
    return data.items;
  },
  async markRead(_userId, id) {
    await http.post<AppNotification>(`/notifications/${encodeURIComponent(id)}/read`);
  },
  async markUnread(_userId, id) {
    await http.post<AppNotification>(`/notifications/${encodeURIComponent(id)}/unread`);
  },
  async markAllRead(_userId) {
    await http.post<{ updated: number }>("/notifications/read-all");
  },
  async remove(_userId, id) {
    await http.delete<void>(`/notifications/${encodeURIComponent(id)}`);
  },
};
