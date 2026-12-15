import { randomBytes } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import session from 'express-session';

const SESSION_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONS = 1000;
const MAX_ANONYMOUS = 500;

declare module 'express-session' {
  interface SessionData {
    userId?: string;
    csrfToken?: string;
  }
}

interface StoredSession {
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  data: string | null;
  userId: string | undefined;
}

export class AuthSessionStore extends session.Store {
  private readonly sessions = new Map<string, StoredSession>();
  private anonymousCount = 0;

  createSessionId(): string {
    if (this.sessions.size >= MAX_SESSIONS || this.anonymousCount >= MAX_ANONYMOUS) {
      this.removeExpired();
    }
    if (this.sessions.size >= MAX_SESSIONS || this.anonymousCount >= MAX_ANONYMOUS) {
      throw new ServiceUnavailableException({
        code: 'AUTH_CAPACITY_EXCEEDED',
        message: 'Превышено допустимое количество сессий. Повторите попытку позже.',
      });
    }

    const id = randomBytes(32).toString('base64url');
    if (this.sessions.has(id)) {
      throw new Error('Unable to allocate a unique session identifier');
    }
    const expiresAt = performance.now() + SESSION_MS;
    const stored: StoredSession = {
      expiresAt,
      timer: setTimeout(() => this.expire(id), SESSION_MS),
      data: null,
      userId: undefined,
    };
    stored.timer.unref();
    this.sessions.set(id, stored);
    this.anonymousCount += 1;
    return id;
  }

  discardUnsaved(sid: string): void {
    if (this.sessions.get(sid)?.data === null) {
      this.remove(sid);
    }
  }

  get(sid: string, callback: (error: Error | null, data?: session.SessionData | null) => void): void {
    const stored = this.getLive(sid);
    if (!stored || stored.data === null) {
      callback(null, null);
      return;
    }
    const data: session.SessionData = JSON.parse(stored.data);
    callback(null, data);
  }

  set(sid: string, data: session.SessionData, callback?: (error?: Error) => void): void {
    const stored = this.getLive(sid);
    if (!stored) {
      this.reportError(callback, new Error('Session is not active'));
      return;
    }
    if (data.userId !== undefined && (typeof data.userId !== 'string' || data.userId.length === 0)) {
      this.reportError(callback, new Error('Invalid session user'));
      return;
    }
    if (stored.data !== null && stored.userId !== data.userId) {
      this.reportError(callback, new Error('Changing session identity requires a new session'));
      return;
    }

    let serialized: string;
    try {
      serialized = JSON.stringify(data);
    } catch (error) {
      this.reportError(callback, error instanceof Error ? error : new Error('Unable to save session'));
      return;
    }
    if (stored.data === null && data.userId !== undefined) {
      this.anonymousCount -= 1;
      stored.expiresAt = performance.now() + SESSION_MS;
      clearTimeout(stored.timer);
      stored.timer = setTimeout(() => this.expire(sid), SESSION_MS);
      stored.timer.unref();
    }
    stored.data = serialized;
    stored.userId = data.userId;
    callback?.();
  }

  destroy(sid: string, callback?: (error?: Error) => void): void {
    this.remove(sid);
    callback?.();
  }

  touch(_sid: string, _data: session.SessionData, callback?: () => void): void {
    callback?.();
  }

  private getLive(sid: string): StoredSession | undefined {
    const stored = this.sessions.get(sid);
    if (stored && performance.now() >= stored.expiresAt) {
      this.remove(sid);
      return undefined;
    }
    return stored;
  }

  private removeExpired(): void {
    for (const sid of this.sessions.keys()) {
      this.getLive(sid);
    }
  }

  private expire(sid: string): void {
    const stored = this.getLive(sid);
    if (!stored) {
      return;
    }
    const delay = Math.max(1, Math.ceil(stored.expiresAt - performance.now()));
    stored.timer = setTimeout(() => this.expire(sid), delay);
    stored.timer.unref();
  }

  private remove(sid: string): void {
    const stored = this.sessions.get(sid);
    if (!stored) {
      return;
    }
    clearTimeout(stored.timer);
    this.sessions.delete(sid);
    if (stored.userId === undefined) {
      this.anonymousCount -= 1;
    }
  }

  private reportError(callback: ((error?: Error) => void) | undefined, error: Error): void {
    if (callback) {
      callback(error);
    } else {
      throw error;
    }
  }
}
