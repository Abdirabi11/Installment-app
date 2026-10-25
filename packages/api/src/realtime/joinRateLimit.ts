













export const JOIN_LIMIT = 30;
export const JOIN_WINDOW_MS = 60_000;

export type JoinRateLimiter = { tryAcquire: (nowMs: number) => boolean };

export const createJoinRateLimiter = (limit = JOIN_LIMIT, windowMs = JOIN_WINDOW_MS): JoinRateLimiter => {
  
  
  const accepted: number[] = [];
  return {
    tryAcquire: (nowMs) => {
      while (accepted.length > 0 && (accepted[0] ?? 0) <= nowMs - windowMs) {
        accepted.shift();
      }
      if (accepted.length >= limit) {
        return false;
      }
      accepted.push(nowMs);
      return true;
    },
  };
};
