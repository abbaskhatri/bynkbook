import { createHash, randomUUID } from "node:crypto";

// Stable, namespaced UUIDv8. The existing primary key serializes concurrent replays.
// Older clients without a key retain their prior create semantics.
export function createOperationId(kind: "entry" | "transfer", business: string, account: string, user: string, key: unknown) {
  if (key === undefined) return randomUUID();
  if (typeof key !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) return null;
  const bytes = createHash("sha256").update(JSON.stringify([kind, business.toLowerCase(), account.toLowerCase(), user, key.toLowerCase()])).digest();
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  return [bytes.subarray(0,4),bytes.subarray(4,6),bytes.subarray(6,8),bytes.subarray(8,10),bytes.subarray(10,16)]
    .map(part => part.toString("hex")).join("-");
}

export const duplicateWrite = { ok: false, code: "CREATE_CONFLICT",
  error: "A record may already exist. Refresh and review the ledger before submitting again." };
