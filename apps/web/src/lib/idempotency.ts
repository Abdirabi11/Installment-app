'use client';

import { useCallback, useRef, useState } from 'react';

// One key per user-intended action, generated once and reused across retries
// of that *same* action (a double-click, a network retry, a step-up retry —
// see step-up.ts). INV-13: the API refuses writes without it, runs an action
// at most once per key, and replays the stored response to a retry.
export const newIdempotencyKey = (): string => crypto.randomUUID();

export const idempotencyHeaders = (idempotencyKey: string): { headers: { 'Idempotency-Key': string } } => ({
  headers: { 'Idempotency-Key': idempotencyKey },
});

// For a form that can be submitted repeatedly (e.g. edit & save, then edit
// again): call renew() after a success, so the next, different save doesn't
// collide with the previous one's key (IDEMPOTENCY_KEY_REUSED).
export const useIdempotencyKey = (): { key: string; renew: () => void } => {
  const [key, setKey] = useState(newIdempotencyKey);
  const renew = useCallback(() => setKey(newIdempotencyKey()), []);
  return { key, renew };
};

// For per-item actions in a list (e.g. "mark done" on each task row): a
// stable key per item while its action is in flight, forgotten once settled.
export const useKeyedIdempotency = (): { keyFor: (id: string) => string; release: (id: string) => void } => {
  const keys = useRef(new Map<string, string>());
  const keyFor = useCallback((id: string) => {
    let key = keys.current.get(id);
    if (!key) {
      key = newIdempotencyKey();
      keys.current.set(id, key);
    }
    return key;
  }, []);
  const release = useCallback((id: string) => {
    keys.current.delete(id);
  }, []);
  return { keyFor, release };
};
