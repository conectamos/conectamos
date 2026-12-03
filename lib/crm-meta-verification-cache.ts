// Adapted from FINSERPAY Atención; no company data or configuration is shared.
import "server-only";

export type AttentionVerifiedMetaConnection = { phoneNumberId: string; wabaId: string; displayPhone: string };

/** Store only a recent provider identity proof, keyed by the private config
 * fingerprint. A throttled refresh must never extend the proof's lifetime. */
export function createAttentionMetaVerificationCache({ ttlMs = 300_000, limit = 8 }: { ttlMs?: number; limit?: number } = {}) {
  const lifetime = Number.isFinite(ttlMs) ? Math.max(0, Math.min(ttlMs, 300_000)) : 300_000;
  const maximumAge = 900_000;
  const capacity = Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 8)) : 8;
  type Entry = {
    verified?: { at: number; value: AttentionVerifiedMetaConnection };
    retry?: { at: number; until: number; error: unknown };
    pending?: Promise<AttentionVerifiedMetaConnection>;
  };
  const entries = new Map<string, Entry>();
  function recent(entry: Entry, instant: number, age: number) {
    const proof = entry.verified;
    return proof && instant >= proof.at && instant - proof.at < age ? proof.value : undefined;
  }
  return {
    invalidate(key: string) { entries.delete(key); },
    async verify(key: string, now: () => number, read: () => Promise<AttentionVerifiedMetaConnection>,
      retryDelay: (error: unknown) => number | null = () => null): Promise<AttentionVerifiedMetaConnection> {
      const instant = now();
      const entry = entries.get(key) ?? {};
      entries.delete(key);
      while (entries.size >= capacity) entries.delete(entries.keys().next().value!);
      entries.set(key, entry);
      const fresh = recent(entry, instant, lifetime);
      if (fresh) return { ...fresh };
      if (entry.pending) return { ...await entry.pending };
      if (entry.retry && instant >= entry.retry.at && instant < entry.retry.until) {
        const cached = recent(entry, instant, maximumAge);
        if (cached) return { ...cached };
        throw entry.retry.error;
      }
      const pending = Promise.resolve().then(read).then(value => {
        entry.verified = { at: now(), value: { ...value } };
        delete entry.retry;
        return value;
      }, error => {
        const delay = retryDelay(error);
        if (delay !== null && entries.get(key) === entry) {
          const at = now();
          entry.retry = { at, until: at + delay, error };
          const cached = recent(entry, at, maximumAge);
          if (cached) return cached;
        } else if (entries.get(key) === entry) {
          entries.delete(key);
        }
        throw error;
      }).finally(() => {
        delete entry.pending;
      });
      entry.pending = pending;
      return { ...await pending };
    },
  };
}

/** Default adapters share checks and cooldowns for an identical configuration.
 * Injected transports get isolated caches unless opted in. */
export const sharedAttentionMetaVerificationCache = createAttentionMetaVerificationCache();
