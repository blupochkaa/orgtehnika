import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { EquipmentStatus, Prisma, TechnicalState } from '@prisma/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureAuthHttp } from '../src/auth-http.js';
import { AuthGuard } from '../src/auth.guard.js';
import { AuthService } from '../src/auth.service.js';
import { hashPassword } from '../src/password.js';
import { PrismaService } from '../src/prisma.service.js';

const origin = 'http://127.0.0.1:5173';
const password = 'correct-test-password';
const userId = randomUUID();
const employeeId = randomUUID();
const equipmentId = randomUUID();
let passwordHash: string;

function getCookie(response: Response): string {
  const header = response.headers.get('set-cookie');
  if (!header) {
    throw new Error('Expected session cookie');
  }
  return header.split(';')[0];
}

describe('authentication and equipment HTTP integration', () => {
  let app: INestApplication;
  let url: string;
  let user: {
    id: string; username: string; passwordHash: string; isBlocked: boolean;
    employeeId: string | null; employee: { id: string } | null;
    roles: Array<{ role: { name: string } }>;
  };
  let findMany: ReturnType<typeof vi.fn>;
  let count: ReturnType<typeof vi.fn>;
  let findFirst: ReturnType<typeof vi.fn>;
  let queryRaw: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    passwordHash = await hashPassword(password);
  });

  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://127.0.0.1/auth_test');
    vi.stubEnv('AUTH_TRUSTED_PROXIES', '');
    vi.spyOn(PrismaService.prototype, 'onModuleInit').mockResolvedValue();
    vi.spyOn(PrismaService.prototype, 'onModuleDestroy').mockResolvedValue();
    user = {
      id: userId, username: 'Admin', passwordHash, isBlocked: false,
      employeeId, employee: { id: employeeId },
      roles: [{ role: { name: 'Администратор' } }],
    };
    app = await NestFactory.create(AppModule, { logger: false });
    const prisma = app.get(PrismaService);
    queryRaw = vi.fn((strings: TemplateStringsArray, value: string) => Promise.resolve(
        strings.join('').includes('"normalized"') ? [{ normalized: value.toLowerCase() }] : [{ id: userId }],
    ));
    Object.defineProperty(prisma, '$queryRaw', {
      configurable: true, value: queryRaw,
    });
    Object.defineProperty(prisma, 'user', {
      configurable: true, value: { findUnique: vi.fn(async () => user) },
    });
    Object.defineProperty(prisma, 'securityEvent', {
      configurable: true, value: { create: vi.fn().mockResolvedValue({}) },
    });
    findMany = vi.fn().mockResolvedValue([]);
    count = vi.fn().mockResolvedValue(0);
    findFirst = vi.fn().mockResolvedValue(null);
    Object.defineProperty(prisma, 'equipment', {
      configurable: true, value: { findMany, count, findFirst, findUnique: vi.fn().mockResolvedValue(null) },
    });
    app.setGlobalPrefix('api');
    configureAuthHttp(app, {
      secret: randomBytes(32).toString('base64url'),
      allowedOrigin: origin,
      localInsecure: true,
      listenHost: '127.0.0.1',
    }, [], async (request) => {
      await app.get(AuthService).recordCsrfRejection('127.0.0.1', request.session?.userId);
    });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  afterEach(async () => {
    await app?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function token(cookie?: string): Promise<{ cookie: string; token: string }> {
    const response = await fetch(`${url}/api/auth/csrf`, {
      headers: cookie ? { cookie } : {},
    });
    expect(response.status).toBe(200);
    const body: { csrfToken: string } = await response.json();
    return { cookie: cookie ?? getCookie(response), token: body.csrfToken };
  }

  async function login(): Promise<{ cookie: string; token: string }> {
    const anonymous = await token();
    const response = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: {
        cookie: anonymous.cookie, origin, 'x-csrf-token': anonymous.token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'Admin', password }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: userId, username: 'Admin', roles: ['Администратор'] });
    const authenticatedCookie = getCookie(response);
    expect(authenticatedCookie).not.toBe(anonymous.cookie);
    return token(authenticatedCookie);
  }

  it('does not trust an anonymous request or client identity header', async () => {
    const response = await fetch(`${url}/api/equipment`, { headers: { 'x-user-id': userId } });
    expect(response.status).toBe(401);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('sets request.user from the verified session on a protected request', async () => {
    const authenticated = await login();
    const guard = vi.spyOn(app.get(AuthGuard), 'canActivate');
    const response = await fetch(`${url}/api/equipment`, { headers: { cookie: authenticated.cookie } });
    expect(response.status).toBe(200);
    const request = guard.mock.calls[0][0].switchToHttp().getRequest<{ user?: { id: string } }>();
    expect(request.user?.id).toBe(userId);
  });

  it('rotates sessions at login, checks CSRF and destroys the session at logout', async () => {
    const authenticated = await login();
    const session = await fetch(`${url}/api/auth/session`, { headers: { cookie: authenticated.cookie } });
    expect(session.status).toBe(200);
    expect(await session.json()).toEqual({ id: userId, username: 'Admin', roles: ['Администратор'] });

    const rejected = await fetch(`${url}/api/auth/logout`, {
      method: 'POST', headers: { cookie: authenticated.cookie, origin },
    });
    expect(rejected.status).toBe(403);
    expect((await fetch(`${url}/api/auth/session`, { headers: { cookie: authenticated.cookie } })).status).toBe(200);

    const logout = await fetch(`${url}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token },
    });
    expect(logout.status).toBe(204);
    expect((await fetch(`${url}/api/auth/session`, { headers: { cookie: authenticated.cookie } })).status).toBe(401);
  });

  it('rejects a user who loses an employee association even when administrator is also assigned', async () => {
    const authenticated = await login();
    user.roles.push({ role: { name: 'Сотрудник' } });
    user.employeeId = null;
    user.employee = null;
    const response = await fetch(`${url}/api/equipment`, { headers: { cookie: authenticated.cookie } });
    expect(response.status).toBe(403);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('does not authenticate when the database is unavailable at login or session validation', async () => {
    const anonymous = await token();
    const dbError = new Prisma.PrismaClientKnownRequestError('Database unavailable', {
      code: 'P1001', clientVersion: '7.10.1',
    });
    queryRaw.mockRejectedValueOnce(dbError);
    const failed = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: {
        cookie: anonymous.cookie, origin, 'x-csrf-token': anonymous.token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'Admin', password }),
    });
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ code: 'DATABASE_UNAVAILABLE' });
    expect((await fetch(`${url}/api/auth/session`, { headers: { cookie: anonymous.cookie } })).status).toBe(401);
    expect((await token(anonymous.cookie)).token).toBe(anonymous.token);

    const authenticated = await login();
    const findUser = vi.mocked(app.get(PrismaService).user.findUnique);
    findUser.mockRejectedValueOnce(dbError);
    const protectedResponse = await fetch(`${url}/api/equipment`, {
      headers: { cookie: authenticated.cookie },
    });
    expect(protectedResponse.status).toBe(503);
    expect(await protectedResponse.json()).toMatchObject({ code: 'DATABASE_UNAVAILABLE' });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('rejects login for an invalid employee association even when other roles are present', async () => {
    user.roles.push({ role: { name: 'Сотрудник' } });
    user.employeeId = null;
    user.employee = null;
    const anonymous = await token();
    const response = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: {
        cookie: anonymous.cookie, origin, 'x-csrf-token': anonymous.token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'Admin', password }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'FORBIDDEN' });
    expect((await fetch(`${url}/api/auth/session`, { headers: { cookie: anonymous.cookie } })).status).toBe(401);
  });

  it('returns the same 404 for a detail forbidden by role as for missing equipment', async () => {
    const authenticated = await login();
    const missing = await fetch(`${url}/api/equipment/${equipmentId}`, {
      headers: { cookie: authenticated.cookie },
    });
    expect(missing.status).toBe(404);
    const body = await missing.json();
    user.roles = [];
    const forbiddenDetail = await fetch(`${url}/api/equipment/${equipmentId}`, {
      headers: { cookie: authenticated.cookie },
    });
    expect(forbiddenDetail.status).toBe(404);
    expect(await forbiddenDetail.json()).toEqual(body);
    const list = await fetch(`${url}/api/equipment`, { headers: { cookie: authenticated.cookie } });
    expect(list.status).toBe(403);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('applies employee scope to list, counts and details', async () => {
    const authenticated = await login();
    user.roles = [{ role: { name: 'Сотрудник' } }];
    const list = await fetch(`${url}/api/equipment?search=PC`, { headers: { cookie: authenticated.cookie } });
    expect(list.status).toBe(200);
    expect(findMany.mock.calls[0][0].where).toMatchObject({ employeeId, status: EquipmentStatus.ISSUED });
    expect(count.mock.calls[0][0].where).toEqual(findMany.mock.calls[0][0].where);
    findFirst.mockResolvedValueOnce({
      id: equipmentId, inventoryNumber: 'PC-1', name: 'ПК', type: 'ПК',
      status: EquipmentStatus.ISSUED, technicalState: TechnicalState.FUNCTIONAL,
      registeredAt: new Date(), employee: { surname: 'Иванов', firstName: 'Иван', patronymic: null },
      description: 'private', operations: [],
    });
    const detail = await fetch(`${url}/api/equipment/${equipmentId}`, { headers: { cookie: authenticated.cookie } });
    expect(detail.status).toBe(200);
    expect(JSON.stringify(await detail.json())).not.toContain('private');
    const register = await fetch(`${url}/api/equipment`, {
      method: 'POST',
      headers: {
        cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token,
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(register.status).toBe(403);
  });
});
