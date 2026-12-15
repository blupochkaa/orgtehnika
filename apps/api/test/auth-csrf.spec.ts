import { ForbiddenException } from '@nestjs/common';
import session from 'express-session';
import { describe, expect, it } from 'vitest';
import { getCsrfToken, verifyCsrf } from '../src/auth-csrf.js';

const allowedOrigin = 'https://equipment.example';
const newSession = (): session.SessionData => ({ cookie: new session.Cookie() });

describe('CSRF protection', () => {
  it('creates a random token and keeps it for the same session', () => {
    const first = newSession();
    const token = getCsrfToken(first);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(getCsrfToken(first)).toBe(token);
    expect(getCsrfToken(newSession())).not.toBe(token);
  });

  it('does not require or check Origin on safe requests', () => {
    const data = newSession();
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(() => verifyCsrf(method, undefined, undefined, data, allowedOrigin)).not.toThrow();
      expect(() => verifyCsrf(method, 'https://other.example', undefined, data, allowedOrigin)).not.toThrow();
    }
  });

  it('accepts a changing request only with the session token and allowed Origin', () => {
    const data = newSession();
    const token = getCsrfToken(data);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(() => verifyCsrf(method, allowedOrigin, token, data, allowedOrigin)).not.toThrow();
    }
  });

  it('rejects missing, null, and untrusted Origins on changing requests', () => {
    const data = newSession();
    const token = getCsrfToken(data);
    for (const origin of [undefined, 'null', 'https://other.example']) {
      expect(() => verifyCsrf('POST', origin, token, data, allowedOrigin)).toThrow(ForbiddenException);
    }
    expect(() => verifyCsrf('POST', 'null', token, data, 'null')).toThrow(ForbiddenException);
  });

  it('rejects missing, altered, and old-session tokens without modifying the session', () => {
    const oldSession = newSession();
    const oldToken = getCsrfToken(oldSession);
    const currentSession = newSession();
    const currentToken = getCsrfToken(currentSession);
    for (const token of [undefined, '', `${currentToken}x`, oldToken]) {
      try {
        verifyCsrf('POST', allowedOrigin, token, currentSession, allowedOrigin);
        throw new Error('Expected CSRF verification to fail');
      } catch (error) {
        expect(error).toBeInstanceOf(ForbiddenException);
        if (!(error instanceof ForbiddenException)) {
          throw error;
        }
        expect(error.getStatus()).toBe(403);
        expect(error.getResponse()).toMatchObject({ code: 'CSRF_REJECTED' });
      }
    }
    expect(getCsrfToken(currentSession)).toBe(currentToken);
  });
});
