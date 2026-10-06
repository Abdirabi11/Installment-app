// Per-socket sliding-window limit on client-initiated room joins
// (join:file / join:branch). join:file costs a scoped database lookup
// (canJoinFile), so an authenticated client spamming it with random ids is
// a cheap way to load Postgres; this drops the excess before any query.
//
// In-memory and per socket on purpose: a socket lives on exactly one API
// instance, so its counter needs no shared store, and it is garbage once
// the socket disconnects. The budget is shared between both events, so
// alternating them gains nothing.
//
// Sized for real use, not the attack: the web app joins once per file
// screen opened, per dashboard branch filter change, and again on every
// reconnect — a fast user clicking through files must never trip it, since
// a dropped join silently stops that screen's live updates.
export const JOIN_LIMIT = 30;
export const JOIN_WINDOW_MS = 60_000;

export type JoinRateLimiter = { tryAcquire: (nowMs: number) => boolean };

export const createJoinRateLimiter = (limit = JOIN_LIMIT, windowMs = JOIN_WINDOW_MS): JoinRateLimiter => {
  // Timestamps of accepted joins inside the current window, oldest first.
  // Bounded by `limit`: rejected attempts are never recorded.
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
