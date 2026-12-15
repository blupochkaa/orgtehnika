import { HttpException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const MAX_PAIRS = 10000;

export interface LoginAttemptResult<T> {
  credentialsValid: boolean;
  value: T;
}

interface AttemptState {
  failures: number;
  expiresAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  pending: number;
  tail: Promise<void>;
}

export class LoginAttemptLimiter {
  private readonly pairs = new Map<string, AttemptState>();

  // Inputs must be validated and normalized; invalid credentials must be returned, not thrown.
  async run<T>(
    sourceIp: string,
    normalizedUsername: string,
    attempt: () => Promise<LoginAttemptResult<T>>,
  ): Promise<T> {
    const key = JSON.stringify([sourceIp, normalizedUsername]);
    let state = this.pairs.get(key);
    if (!state) {
      if (this.pairs.size >= MAX_PAIRS) {
        this.removeExpiredPairs();
      }
      if (this.pairs.size >= MAX_PAIRS) {
        throw new ServiceUnavailableException({
          code: 'AUTH_CAPACITY_EXCEEDED',
          message: 'Превышено допустимое количество попыток входа. Повторите попытку позже.',
        });
      }
      state = {
        failures: 0,
        expiresAt: null,
        timer: null,
        pending: 0,
        tail: Promise.resolve(),
      };
      this.pairs.set(key, state);
    }

    state.pending += 1;
    const previous = state.tail;
    let release!: () => void;
    state.tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;

    try {
      this.expireIfNeeded(state);
      if (state.failures >= MAX_FAILURES) {
        throw new HttpException({
          code: 'TOO_MANY_ATTEMPTS',
          message: 'Слишком много попыток входа. Повторите попытку позже.',
        }, HttpStatus.TOO_MANY_REQUESTS);
      }

      const result = await attempt();
      if (!result.credentialsValid) {
        this.expireIfNeeded(state);
        if (state.failures === 0) {
          state.expiresAt = performance.now() + WINDOW_MS;
          this.scheduleExpiration(key, state);
        }
        state.failures += 1;
      }
      return result.value;
    } finally {
      state.pending -= 1;
      release();
      if (state.pending === 0 && state.failures === 0) {
        this.pairs.delete(key);
      }
    }
  }

  private expireIfNeeded(state: AttemptState): void {
    if (state.expiresAt !== null && performance.now() >= state.expiresAt) {
      this.clearWindow(state);
    }
  }

  private removeExpiredPairs(): void {
    for (const [key, state] of this.pairs) {
      this.expireIfNeeded(state);
      if (state.pending === 0 && state.failures === 0) {
        this.pairs.delete(key);
      }
    }
  }

  private scheduleExpiration(key: string, state: AttemptState): void {
    if (state.expiresAt === null) {
      return;
    }
    const delay = Math.max(1, Math.ceil(state.expiresAt - performance.now()));
    state.timer = setTimeout(() => {
      this.expireIfNeeded(state);
      if (state.expiresAt !== null) {
        this.scheduleExpiration(key, state);
      } else if (state.pending === 0) {
        this.pairs.delete(key);
      }
    }, delay);
    state.timer.unref();
  }

  private clearWindow(state: AttemptState): void {
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.failures = 0;
    state.expiresAt = null;
  }
}
