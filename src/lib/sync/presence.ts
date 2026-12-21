/**
 * Presence helpers for the collaboration socket. Framework-free.
 *
 * The backend lists presence per connection (`collaboration/hub.py`), so a person with
 * the draft open in two tabs arrives twice. The interface shows people, not connections.
 */
import type { CaseRole } from "@/lib/api/types";

/** One entry of `presence.updated` / `ready.presence`, as the server sends it. */
export interface PresenceEntry {
  user_id: string;
  display_name: string;
  role: CaseRole;
  active_block_id: string | null;
}

/**
 * One entry per person, keyed by `user_id`, in the order people first appear.
 * The name and role come from the person's newest connection (a role change reaches
 * every connection, a later one is never older). The position is the newest connection
 * that reports one, so a second tab left idle does not hide where the person is working.
 * A person stays listed for as long as any of their connections is in the list.
 */
export function collapsePresence(entries: readonly PresenceEntry[]): PresenceEntry[] {
  const people = new Map<string, PresenceEntry>();
  for (const entry of entries) {
    if (typeof entry?.user_id !== "string" || entry.user_id === "") continue;
    const seen = people.get(entry.user_id);
    people.set(entry.user_id, {
      user_id: entry.user_id,
      display_name: entry.display_name,
      role: entry.role,
      active_block_id: entry.active_block_id ?? seen?.active_block_id ?? null,
    });
  }
  return Array.from(people.values());
}

export function samePresence(a: readonly PresenceEntry[], b: readonly PresenceEntry[]): boolean {
  return (
    a.length === b.length &&
    a.every((entry, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        other.user_id === entry.user_id &&
        other.display_name === entry.display_name &&
        other.role === entry.role &&
        other.active_block_id === entry.active_block_id
      );
    })
  );
}

/** For the editor: block ID → names of the other people whose cursor is in it. */
export function blocksWithPeople(
  people: readonly PresenceEntry[],
  selfId: string,
): Record<string, string[]> {
  const byBlock: Record<string, string[]> = {};
  for (const person of people) {
    if (person.user_id === selfId || !person.active_block_id) continue;
    (byBlock[person.active_block_id] ??= []).push(person.display_name);
  }
  return byBlock;
}
