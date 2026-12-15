import { ServiceUnavailableException } from '@nestjs/common';
import session from 'express-session';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthSessionStore } from '../src/auth-session-store.js';

const SESSION_MS = 8 * 60 * 60 * 1000;

function data(userId?: string): session.SessionData {
  return { cookie: new session.Cookie(), csrfToken: 'test-token', userId };
}

function save(store: AuthSessionStore, id: string, value: session.SessionData): Promise<void> {
  return new Promise((resolve, reject) => {
    store.set(id, value, (error) => error ? reject(error) : resolve());
  });
}

function load(store: AuthSessionStore, id: string): Promise<session.SessionData | null | undefined> {
  return new Promise((resolve, reject) => {
    store.get(id, (error, value) => error ? reject(error) : resolve(value));
  });
}

function destroy(store: AuthSessionStore, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    store.destroy(id, (error) => error ? reject(error) : resolve());
  });
}

describe('authentication session store', () => {
  let store: AuthSessionStore;

  beforeEach(() => {
    vi.useFakeTimers();
    store = new AuthSessionStore();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('expires a saved session after eight hours without extending it on activity', async () => {
    const id = store.createSessionId();
    await save(store, id, data('user'));
    vi.advanceTimersByTime(SESSION_MS - 1);
    expect((await load(store, id))?.userId).toBe('user');
    store.touch(id, data('user'));
    vi.advanceTimersByTime(1);
    expect(await load(store, id)).toBeNull();
  });

  it('starts the authenticated session lifetime when the new session is saved', async () => {
    const id = store.createSessionId();
    vi.advanceTimersByTime(60 * 60 * 1000);
    await save(store, id, data('user'));
    vi.advanceTimersByTime(7 * 60 * 60 * 1000);
    expect((await load(store, id))?.userId).toBe('user');
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(await load(store, id)).toBeNull();
  });

  it('does not allow a destroyed or expired session to be saved again', async () => {
    const destroyed = store.createSessionId();
    await save(store, destroyed, data('user'));
    await destroy(store, destroyed);
    await expect(save(store, destroyed, data('user'))).rejects.toThrow();
    expect(await load(store, destroyed)).toBeNull();

    const expired = store.createSessionId();
    await save(store, expired, data('user'));
    vi.advanceTimersByTime(SESSION_MS);
    await expect(save(store, expired, data('user'))).rejects.toThrow();
    expect(await load(store, expired)).toBeNull();
  });

  it('requires a new identifier instead of authenticating an existing anonymous session', async () => {
    const oldId = store.createSessionId();
    await save(store, oldId, data());
    await expect(save(store, oldId, data('user'))).rejects.toThrow();
    await destroy(store, oldId);

    const newId = store.createSessionId();
    expect(newId).not.toBe(oldId);
    await save(store, newId, data('user'));
    expect((await load(store, newId))?.userId).toBe('user');
    expect(await load(store, oldId)).toBeNull();
  });

  it('limits anonymous sessions without removing existing sessions early', async () => {
    const ids = Array.from({ length: 500 }, () => store.createSessionId());
    await save(store, ids[0], data());
    expect(() => store.createSessionId()).toThrow(ServiceUnavailableException);
    expect((await load(store, ids[0]))?.csrfToken).toBe('test-token');

    await destroy(store, ids[1]);
    expect(store.createSessionId()).toBeTypeOf('string');
  });

  it('limits all sessions including reserved but not yet saved sessions', async () => {
    for (let i = 0; i < 500; i += 1) {
      await save(store, store.createSessionId(), data(`user-${i}`));
    }
    const anonymousIds = Array.from({ length: 500 }, () => store.createSessionId());
    expect(() => store.createSessionId()).toThrow(ServiceUnavailableException);
    await destroy(store, anonymousIds[0]);
    expect(store.createSessionId()).toBeTypeOf('string');
  }, 30000);

  it('returns copies rather than allowing changes without saving', async () => {
    const id = store.createSessionId();
    const original = data('user');
    await save(store, id, original);
    original.userId = 'changed';
    const first = await load(store, id);
    expect(first?.userId).toBe('user');
    if (!first) {
      throw new Error('Expected a session');
    }
    first.userId = 'changed-again';
    expect((await load(store, id))?.userId).toBe('user');
  });

  it('releases expired reservations when the anonymous capacity is full', () => {
    Array.from({ length: 500 }, () => store.createSessionId());
    expect(() => store.createSessionId()).toThrow(ServiceUnavailableException);
    vi.advanceTimersByTime(SESSION_MS);
    expect(store.createSessionId()).toBeTypeOf('string');
  });

  it('discards an unsaved reservation without removing a saved session', async () => {
    const saved = store.createSessionId();
    await save(store, saved, data());
    store.discardUnsaved(saved);
    expect(await load(store, saved)).not.toBeNull();

    const unsaved = store.createSessionId();
    store.discardUnsaved(unsaved);
    await expect(save(store, unsaved, data())).rejects.toThrow();
  });
});
