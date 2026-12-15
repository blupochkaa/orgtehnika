import { HttpException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginAttemptLimiter } from '../src/login-attempt-limiter.js';

const WINDOW_MS = 15 * 60 * 1000;
const source = '192.0.2.1';
const username = 'user';
const failed = async () => ({ credentialsValid: false, value: 'invalid' });
const succeeded = async () => ({ credentialsValid: true, value: 'authenticated' });

function expectHttpError(error: unknown, status: number, code: string): void {
  expect(error).toBeInstanceOf(HttpException);
  if (!(error instanceof HttpException)) {
    throw new Error('Expected an HTTP exception');
  }
  expect(error.getStatus()).toBe(status);
  expect(error.getResponse()).toMatchObject({ code });
}

async function catchError(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the action to fail');
}

describe('login attempt limiter', () => {
  let limiter: LoginAttemptLimiter;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    limiter = new LoginAttemptLimiter();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('blocks further attempts after five failures until the window expires', async () => {
    for (let i = 0; i < 5; i += 1) {
      expect(await limiter.run(source, username, failed)).toBe('invalid');
    }

    vi.advanceTimersByTime(WINDOW_MS - 1);
    const verify = vi.fn(succeeded);
    expectHttpError(
      await catchError(() => limiter.run(source, username, verify)),
      429,
      'TOO_MANY_ATTEMPTS',
    );
    expect(verify).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(await limiter.run(source, username, succeeded)).toBe('authenticated');
  });

  it('keeps failures after a successful login before the limit', async () => {
    for (let i = 0; i < 4; i += 1) {
      await limiter.run(source, username, failed);
    }
    expect(await limiter.run(source, username, succeeded)).toBe('authenticated');
    await limiter.run(source, username, failed);

    expectHttpError(
      await catchError(() => limiter.run(source, username, succeeded)),
      429,
      'TOO_MANY_ATTEMPTS',
    );
  });

  it('isolates counters by source and normalized username', async () => {
    for (let i = 0; i < 5; i += 1) {
      await limiter.run(source, username, failed);
    }

    expect(await limiter.run('192.0.2.2', username, succeeded)).toBe('authenticated');
    expect(await limiter.run(source, 'another-user', succeeded)).toBe('authenticated');
  });

  it('does not count errors from the credential check as failures', async () => {
    const databaseError = new Error('database unavailable');
    for (let i = 0; i < 6; i += 1) {
      await expect(
        limiter.run(source, username, async () => { throw databaseError; }),
      ).rejects.toBe(databaseError);
    }

    expect(await limiter.run(source, username, succeeded)).toBe('authenticated');
  });

  it('serializes concurrent attempts so a correct password cannot bypass five failures', async () => {
    let finishFirst: (() => void) | undefined;
    const firstStarted = vi.fn();
    const first = limiter.run(source, username, async () => {
      firstStarted();
      await new Promise<void>((resolve) => { finishFirst = resolve; });
      return failed();
    });
    void first.catch(() => undefined);
    await Promise.resolve();
    expect(firstStarted).toHaveBeenCalledOnce();

    const pendingFailures = Array.from({ length: 4 }, () =>
      limiter.run(source, username, failed),
    );
    const correctPassword = vi.fn(succeeded);
    const blocked = catchError(() => limiter.run(source, username, correctPassword));

    if (!finishFirst) {
      throw new Error('First attempt did not start');
    }
    finishFirst();
    await Promise.all([first, ...pendingFailures]);
    expectHttpError(await blocked, 429, 'TOO_MANY_ATTEMPTS');
    expect(correctPassword).not.toHaveBeenCalled();
  });

  it('does not make a different pair wait for a pending check', async () => {
    let finishAttempt: (() => void) | undefined;
    const pending = limiter.run(source, username, async () => {
      await new Promise<void>((resolve) => { finishAttempt = resolve; });
      return failed();
    });
    await Promise.resolve();

    expect(await limiter.run(source, 'another-user', succeeded)).toBe('authenticated');
    if (!finishAttempt) {
      throw new Error('Pending attempt did not start');
    }
    finishAttempt();
    await expect(pending).resolves.toBe('invalid');
  });

  it('rejects new pairs at capacity without deleting active counters', async () => {
    for (let i = 0; i < 10000; i += 1) {
      await limiter.run(source, `user-${i}`, failed);
    }

    expectHttpError(
      await catchError(() => limiter.run(source, 'new-user', succeeded)),
      503,
      'AUTH_CAPACITY_EXCEEDED',
    );
    expect(await limiter.run(source, 'user-0', succeeded)).toBe('authenticated');
    for (let i = 0; i < 4; i += 1) {
      await limiter.run(source, 'user-0', failed);
    }
    expectHttpError(
      await catchError(() => limiter.run(source, 'user-0', succeeded)),
      429,
      'TOO_MANY_ATTEMPTS',
    );

    vi.advanceTimersByTime(WINDOW_MS);
    expect(await limiter.run(source, 'new-user', succeeded)).toBe('authenticated');
  }, 30000);

  it('reserves capacity while the first attempt for a pair is running', async () => {
    for (let i = 0; i < 9999; i += 1) {
      await limiter.run(source, `user-${i}`, failed);
    }
    let finishAttempt: (() => void) | undefined;
    const pending = limiter.run(source, 'pending-user', async () => {
      await new Promise<void>((resolve) => { finishAttempt = resolve; });
      return succeeded();
    });
    await Promise.resolve();

    expectHttpError(
      await catchError(() => limiter.run(source, 'new-user', succeeded)),
      503,
      'AUTH_CAPACITY_EXCEEDED',
    );
    if (!finishAttempt) {
      throw new Error('Pending attempt did not start');
    }
    finishAttempt();
    await expect(pending).resolves.toBe('authenticated');
    expect(await limiter.run(source, 'new-user', succeeded)).toBe('authenticated');
  }, 30000);

  it('reclaims expired counters at capacity even if their timers have not run yet', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    for (let i = 0; i < 10000; i += 1) {
      await limiter.run(source, `user-${i}`, failed);
    }
    clock.mockReturnValue(WINDOW_MS);
    expect(await limiter.run(source, 'new-user', succeeded)).toBe('authenticated');
    clock.mockRestore();
  }, 30000);
});
