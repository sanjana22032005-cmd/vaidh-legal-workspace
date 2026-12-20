/** UUIDs for request IDs and idempotency keys (later: op_id, client_id). */
export function uuid(): string {
  return crypto.randomUUID();
}
