import type { MessageSender, OutboundMessage, SendResult } from './types.js';

// §17 "Circuit breaker per provider." When a provider is down, every send
// would otherwise wait out its own timeout and the notification workers
// would spend their time stalled on a dead endpoint. After
// `failureThreshold` consecutive failures the breaker OPENs: sends fail
// instantly (CircuitOpenError, no provider call), BullMQ retries them later
// with backoff, and the rest of the worker keeps moving. After `openMs` one
// trial send is let through (HALF_OPEN): success closes the breaker,
// failure opens it again for another `openMs`.
//
// State is per process: each worker instance judges the provider on its
// own traffic. `now` is injected so tests can move time.
export class CircuitOpenError extends Error {
  constructor(provider: string, retryAtMs: number) {
    super(`Circuit open for ${provider}; next attempt allowed at ${new Date(retryAtMs).toISOString()}`);
    this.name = 'CircuitOpenError';
  }
}

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export class CircuitBreakingSender implements MessageSender {
  readonly channel;
  readonly provider;
  private consecutiveFailures = 0;
  private openedAt: number | null = null;
  private trialInFlight = false;

  constructor(
    private readonly inner: MessageSender,
    private readonly options: { failureThreshold: number; openMs: number; now?: () => number } = { failureThreshold: 5, openMs: 60_000 },
  ) {
    this.channel = inner.channel;
    this.provider = inner.provider;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  get state(): CircuitState {
    if (this.openedAt === null) return 'CLOSED';
    return this.now() - this.openedAt >= this.options.openMs ? 'HALF_OPEN' : 'OPEN';
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    const state = this.state;
    if (state === 'OPEN' || (state === 'HALF_OPEN' && this.trialInFlight)) {
      throw new CircuitOpenError(this.provider, (this.openedAt ?? this.now()) + this.options.openMs);
    }
    const isTrial = state === 'HALF_OPEN';
    if (isTrial) this.trialInFlight = true;
    try {
      const result = await this.inner.send(message);
      this.consecutiveFailures = 0;
      this.openedAt = null;
      return result;
    } catch (err) {
      this.consecutiveFailures += 1;
      if (isTrial || this.consecutiveFailures >= this.options.failureThreshold) {
        this.openedAt = this.now();
      }
      throw err;
    } finally {
      if (isTrial) this.trialInFlight = false;
    }
  }
}
