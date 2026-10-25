'use client';

import { useCallback, useRef, useState } from 'react';





export const newIdempotencyKey = (): string => crypto.randomUUID();

export const idempotencyHeaders = (idempotencyKey: string): { headers: { 'Idempotency-Key': string } } => ({
  headers: { 'Idempotency-Key': idempotencyKey },
});




export const useIdempotencyKey = (): { key: string; renew: () => void } => {
  const [key, setKey] = useState(newIdempotencyKey);
  const renew = useCallback(() => setKey(newIdempotencyKey()), []);
  return { key, renew };
};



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
