import { useCallback, useRef } from "react";
import { uuid } from "@/lib/ids";

/**
 * One Idempotency-Key per user action (API contracts §1.4). Retrying the same action
 * reuses its key, so a lost response cannot create a duplicate; changing what is being
 * sent starts a new action with a new key.
 */
export function useIdempotencyKey(): (fingerprint: string) => string {
  const current = useRef<{ fingerprint: string; key: string } | null>(null);
  return useCallback((fingerprint: string) => {
    if (current.current?.fingerprint !== fingerprint) {
      current.current = { fingerprint, key: uuid() };
    }
    return current.current.key;
  }, []);
}
