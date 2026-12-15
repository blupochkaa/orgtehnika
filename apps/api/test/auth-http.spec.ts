import { randomBytes } from 'node:crypto';
import { Controller, Get, Module, Next, Post, Req, Res } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { AuthSessionStore } from '../src/auth-session-store.js';
import {
  createAuthSessionMiddleware,
  createCsrfMiddleware,
  csrfTokenEndpoint,
} from '../src/auth-http.js';

const allowedOrigin = 'http://127.0.0.1:5173';

@Controller('test')
class TestController {
  @Get('csrf')
  csrf(@Req() req: Request, @Res() res: Response, @Next() next: NextFunction): void {
    csrfTokenEndpoint(req, res, next);
  }

  @Get('empty')
  empty(@Res() res: Response): void {
    res.status(204).end();
  }

  @Post('change')
  change(@Res() res: Response): void {
    res.status(204).end();
  }

  @Post('rotate')
  rotate(@Req() req: Request, @Res() res: Response, @Next() next: NextFunction): void {
    req.session.regenerate((error: Error) => {
      if (error) {
        next(error);
        return;
      }
      req.session.save((saveError: Error) => {
        if (saveError) {
          next(saveError);
          return;
        }
        res.status(204).end();
      });
    });
  }

  @Post('logout')
  logout(@Req() req: Request, @Res() res: Response, @Next() next: NextFunction): void {
    req.session.destroy((error: Error) => {
      if (error) {
        next(error);
        return;
      }
      res.clearCookie('connect.sid');
      res.status(204).end();
    });
  }
}

@Module({ controllers: [TestController] })
class TestModule {}

function cookie(response: globalThis.Response): string {
  const value = response.headers.get('set-cookie');
  if (!value) {
    throw new Error('Expected a session cookie');
  }
  return value.split(';')[0];
}

describe('HTTP sessions and CSRF', () => {
  let app: INestApplication;
  let baseUrl: string;
  let recordRejection: Mock<(request: Request) => Promise<void>>;
  let logError: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    const store = new AuthSessionStore();
    recordRejection = vi.fn<(request: Request) => Promise<void>>().mockResolvedValue(undefined);
    app = await NestFactory.create(TestModule, { logger: false });
    app.use(createAuthSessionMiddleware({
      secret: randomBytes(32).toString('base64url'),
      allowedOrigin,
      localInsecure: true,
      listenHost: '127.0.0.1',
    }, store));
    app.use(createCsrfMiddleware(allowedOrigin, recordRejection));
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterEach(async () => {
    logError?.mockRestore();
    await app?.close();
  });

  it('issues a non-cacheable session token and accepts it only with its cookie and Origin', async () => {
    const response = await fetch(`${baseUrl}/test/csrf`);
    const setCookie = response.headers.get('set-cookie');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    const sessionCookie = cookie(response);
    const body: { csrfToken: string } = await response.json();

    const repeat = await fetch(`${baseUrl}/test/csrf`, {
      headers: { cookie: sessionCookie },
    });
    expect(await repeat.json()).toEqual(body);
    const changed = await fetch(`${baseUrl}/test/change`, {
      method: 'POST',
      headers: { cookie: sessionCookie, origin: allowedOrigin, 'x-csrf-token': body.csrfToken },
    });
    expect(changed.status).toBe(204);
  });

  it('keeps the session after CSRF rejection and rejects stale tokens after rotation or logout', async () => {
    const first = await fetch(`${baseUrl}/test/csrf`);
    const oldCookie = cookie(first);
    const { csrfToken: oldToken }: { csrfToken: string } = await first.json();
    const denied = await fetch(`${baseUrl}/test/logout`, {
      method: 'POST',
      headers: { cookie: oldCookie, origin: allowedOrigin },
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: 'CSRF_REJECTED' });

    const rotated = await fetch(`${baseUrl}/test/rotate`, {
      method: 'POST',
      headers: { cookie: oldCookie, origin: allowedOrigin, 'x-csrf-token': oldToken },
    });
    expect(rotated.status).toBe(204);
    const newCookie = cookie(rotated);
    expect(newCookie).not.toBe(oldCookie);
    const stale = await fetch(`${baseUrl}/test/change`, {
      method: 'POST',
      headers: { cookie: newCookie, origin: allowedOrigin, 'x-csrf-token': oldToken },
    });
    expect(stale.status).toBe(403);
    const refreshed = await fetch(`${baseUrl}/test/csrf`, { headers: { cookie: newCookie } });
    const { csrfToken: newToken }: { csrfToken: string } = await refreshed.json();
    expect(newToken).not.toBe(oldToken);
    const logout = await fetch(`${baseUrl}/test/logout`, {
      method: 'POST',
      headers: { cookie: newCookie, origin: allowedOrigin, 'x-csrf-token': newToken },
    });
    expect(logout.status).toBe(204);
    const reuse = await fetch(`${baseUrl}/test/change`, {
      method: 'POST',
      headers: { cookie: newCookie, origin: allowedOrigin, 'x-csrf-token': newToken },
    });
    expect(reuse.status).toBe(403);
  });

  it('keeps the denial when recording a CSRF event fails', async () => {
    const { Logger } = await import('@nestjs/common');
    logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    recordRejection.mockRejectedValueOnce(new Error('database unavailable'));
    const response = await fetch(`${baseUrl}/test/change`, { method: 'POST' });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'CSRF_REJECTED' });
    expect(recordRejection).toHaveBeenCalledOnce();
    expect(logError).toHaveBeenCalled();
  });

  it('releases unsaved anonymous sessions after requests without a token', async () => {
    for (let i = 0; i < 501; i += 1) {
      const response = await fetch(`${baseUrl}/test/empty`);
      expect(response.status).toBe(204);
    }
    expect((await fetch(`${baseUrl}/test/csrf`)).status).toBe(200);
  }, 30000);

  it('returns 503 when all anonymous session slots are occupied', async () => {
    for (let i = 0; i < 500; i += 1) {
      expect((await fetch(`${baseUrl}/test/csrf`)).status).toBe(200);
    }
    const response = await fetch(`${baseUrl}/test/csrf`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'AUTH_CAPACITY_EXCEEDED' });
  }, 30000);

  it('rejects missing secrets and insecure non-loopback configuration', () => {
    const config = {
      secret: randomBytes(32).toString('base64url'),
      allowedOrigin,
      localInsecure: true,
      listenHost: '127.0.0.1',
    };
    expect(() => createAuthSessionMiddleware({ ...config, secret: '' }, new AuthSessionStore())).toThrow();
    expect(() => createAuthSessionMiddleware({ ...config, listenHost: '0.0.0.0' }, new AuthSessionStore())).toThrow();
    expect(() => createAuthSessionMiddleware({
      ...config,
      allowedOrigin: 'http://example.test',
    }, new AuthSessionStore())).toThrow();
    expect(() => createAuthSessionMiddleware({ ...config, localInsecure: false }, new AuthSessionStore())).toThrow();
  });

  it('sets Secure on cookies when HTTPS is reported by the trusted local proxy', async () => {
    await app.close();
    const secureOrigin = 'https://equipment.example';
    app = await NestFactory.create(TestModule, { logger: false });
    app.getHttpAdapter().getInstance().set('trust proxy', 'loopback');
    app.use(createAuthSessionMiddleware({
      secret: randomBytes(32).toString('base64url'),
      allowedOrigin: secureOrigin,
      localInsecure: false,
      listenHost: '127.0.0.1',
    }, new AuthSessionStore()));
    app.use(createCsrfMiddleware(secureOrigin, recordRejection));
    await app.listen(0, '127.0.0.1');
    const response = await fetch(`${await app.getUrl()}/test/csrf`, {
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toMatch(/;\s*Secure(?:;|$)/i);
  });
});
