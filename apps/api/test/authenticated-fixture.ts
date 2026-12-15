import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { vi } from 'vitest';
import { createAuthSessionMiddleware, createCsrfMiddleware } from '../src/auth-http.js';
import { AuthSessionStore } from '../src/auth-session-store.js';
import { hashPassword } from '../src/password.js';
import { PrismaService } from '../src/prisma.service.js';

const origin = 'http://127.0.0.1:5173';
const password = 'correct-test-password';
let passwordHash: Promise<string> | undefined;

export async function listenAsAdministrator(
  application: INestApplication,
  userId: string,
): Promise<Record<string, string>> {
  passwordHash ??= hashPassword(password);
  const prisma = application.get(PrismaService);
  Object.defineProperty(prisma, '$queryRaw', {
    configurable: true,
    value: vi.fn((strings: TemplateStringsArray, value: string) => Promise.resolve(
      strings.join('').includes('"normalized"') ? [{ normalized: value.toLowerCase() }] : [{ id: userId }],
    )),
  });
  Object.defineProperty(prisma, 'user', {
    configurable: true,
    value: { findUnique: vi.fn().mockResolvedValue({
      id: userId, username: 'admin', passwordHash: await passwordHash, isBlocked: false,
      employeeId: null, employee: null, roles: [{ role: { name: 'Администратор' } }],
    }) },
  });
  Object.defineProperty(prisma, 'securityEvent', {
    configurable: true, value: { create: vi.fn().mockResolvedValue({}) },
  });
  application.use(createAuthSessionMiddleware({
    secret: randomBytes(32).toString('base64url'),
    allowedOrigin: origin,
    localInsecure: true,
    listenHost: '127.0.0.1',
  }, new AuthSessionStore()));
  application.use(createCsrfMiddleware(origin, async () => undefined));
  await application.listen(0, '127.0.0.1');
  const url = await application.getUrl();
  const first = await fetch(`${url}/api/auth/csrf`);
  const anonymousCookie = first.headers.get('set-cookie')?.split(';')[0];
  if (!anonymousCookie || first.status !== 200) {
    throw new Error('Failed to obtain an anonymous session');
  }
  const firstToken: { csrfToken: string } = await first.json();
  const login = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: {
      cookie: anonymousCookie, origin, 'x-csrf-token': firstToken.csrfToken,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ username: 'admin', password }),
  });
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  if (!cookie || login.status !== 200) {
    throw new Error(`Failed to authenticate test administrator: ${login.status}`);
  }
  const tokenResponse = await fetch(`${url}/api/auth/csrf`, { headers: { cookie } });
  if (tokenResponse.status !== 200) {
    throw new Error('Failed to obtain an authenticated CSRF token');
  }
  const token: { csrfToken: string } = await tokenResponse.json();
  return { cookie, origin, 'x-csrf-token': token.csrfToken };
}
