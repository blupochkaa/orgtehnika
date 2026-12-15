import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { EquipmentStatus, Prisma, TechnicalState } from '@prisma/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureAuthHttp } from '../src/auth-http.js';
import { AuthGuard } from '../src/auth.guard.js';
import { AuthService } from '../src/auth.service.js';
import { EquipmentIssueService } from '../src/equipment-issue.controller.js';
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
  let issueRequests: {
    createMany: ReturnType<typeof vi.fn>;
    findUniqueOrThrow: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };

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
    const records = new Map<string, Record<string, unknown>>();
    issueRequests = {
      createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown> & { requestId: string }> }) => {
        for (const record of data) if (!records.has(record.requestId)) records.set(record.requestId, { ...record });
        return { count: data.length };
      }),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { requestId: string } }) => {
        const record = records.get(where.requestId);
        if (!record) throw new Error('Missing issue request');
        return record;
      }),
      update: vi.fn(async ({ where, data }: { where: { requestId: string }; data: Record<string, unknown> }) => {
        const record = records.get(where.requestId);
        if (!record) throw new Error('Missing issue request');
        Object.assign(record, data);
        return record;
      }),
    };
    Object.defineProperty(prisma, 'equipmentIssueRequest', { configurable: true, value: issueRequests });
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

  it('lists working employees only for users permitted to issue equipment', async () => {
    const list = vi.fn().mockResolvedValue([{ id: employeeId, surname: 'Иванов', firstName: 'Иван', patronymic: null }]);
    Object.defineProperty(app.get(PrismaService), 'employee', { configurable: true, value: { findMany: list } });
    const anonymous = await fetch(`${url}/api/equipment-issue/employees`);
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({ code: 'UNAUTHENTICATED', message: expect.any(String) });
    const authenticated = await login();
    const headers = { cookie: authenticated.cookie };
    const response = await fetch(`${url}/api/equipment-issue/employees`, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ items: [{ id: employeeId, surname: 'Иванов', firstName: 'Иван', patronymic: null }] });
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ where: { workStatus: 'WORKING' } }));
    user.roles = [{ role: { name: 'Бухгалтер' } }];
    const forbidden = await fetch(`${url}/api/equipment-issue/employees`, { headers });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ code: 'FORBIDDEN', message: expect.any(String) });
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('protects the result lookup with the existing issue permissions', async () => {
    const requestId = randomUUID();
    const result = vi.spyOn(EquipmentIssueService.prototype, 'result')
      .mockResolvedValue({ state: 'NOT_FOUND' });
    const endpoint = `${url}/api/equipment/${equipmentId}/issue-requests/${requestId}`;
    expect((await fetch(endpoint)).status).toBe(401);
    const authenticated = await login();
    const headers = { cookie: authenticated.cookie };
    const response = await fetch(endpoint, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ state: 'NOT_FOUND' });
    expect(result).toHaveBeenCalledWith(equipmentId, requestId, userId);
    user.roles = [{ role: { name: 'Бухгалтер' } }];
    const denied = await fetch(endpoint, { headers });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: 'FORBIDDEN' });
    expect(result).toHaveBeenCalledTimes(1);
  });

  it('re-reads a result committed while the status check acquired its lock', async () => {
    const requestId = randomUUID();
    const operationId = randomUUID();
    const findUnique = vi.fn()
      .mockResolvedValueOnce({ actorUserId: userId, equipmentId, state: 'PROCESSING' })
      .mockResolvedValueOnce({ actorUserId: userId, equipmentId, state: 'SUCCEEDED', operationId });
    const transaction = vi.fn(async (callback: (client: unknown) => Promise<unknown>) =>
      callback({ equipmentIssueRequest: { findUnique }, $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]) }));
    const prisma = app.get(PrismaService);
    Object.defineProperty(prisma, '$transaction', { configurable: true, value: transaction });
    expect(await new EquipmentIssueService(prisma).result(equipmentId, requestId, userId))
      .toEqual({ state: 'SUCCEEDED', equipmentId, operationId });
  });

  it('records a stale role snapshot as a final refusal without issuing equipment', async () => {
    const transaction = vi.fn(async (callback: (client: unknown) => Promise<unknown>) =>
      callback({ $queryRaw: vi.fn().mockResolvedValue([]), equipmentIssueRequest: issueRequests }));
    Object.defineProperty(app.get(PrismaService), '$transaction', { configurable: true, value: transaction });
    const authenticated = await login();
    const response = await fetch(`${url}/api/equipment/${equipmentId}/issue`, {
      method: 'POST',
      headers: {
        cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token, 'content-type': 'application/json',
        'x-issue-roles': encodeURIComponent(JSON.stringify(['Ответственный за оргтехнику'])),
      },
      body: JSON.stringify({ employeeId, plannedReturnAt: '2099-01-01T00:00:00Z', requestId: randomUUID() }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'SESSION_CHANGED' });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(issueRequests.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ state: 'REJECTED', errorCode: 'SESSION_CHANGED' }),
    }));
  });

  it('creates an issue with the authenticated actor and blocks invalid input and CSRF', async () => {
    const operationId = randomUUID();
    const roomId = randomUUID();
    const lock = vi.fn()
      .mockResolvedValueOnce([{ id: employeeId, working: true, surname: 'Иванов', firstName: 'Иван', patronymic: null }])
      .mockResolvedValueOnce([{ id: equipmentId, available: true, functional: true, roomId, warehouseId: null }])
      .mockResolvedValueOnce([{ id: roomId, name: '101' }]);
    const update = vi.fn().mockResolvedValue({});
    const create = vi.fn().mockResolvedValue({ id: operationId });
    const transaction = vi.fn(async (callback: (client: unknown) => Promise<unknown>) =>
      callback({
        $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) =>
          strings.join('').includes('pg_advisory_xact_lock') || strings.join('').includes('equipment_issue_request')
            ? Promise.resolve([]) : lock(strings, ...values),
        equipmentIssueRequest: issueRequests, equipment: { update }, operation: { create },
      }));
    Object.defineProperty(app.get(PrismaService), '$transaction', { configurable: true, value: transaction });
    const authenticated = await login();
    const base = `${url}/api/equipment/${equipmentId}/issue`;
    const headers = { cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token, 'content-type': 'application/json' };
    const input = { employeeId, plannedReturnAt: '2099-01-15T14:30:00+03:00', requestId: randomUUID() };
    const csrf = await fetch(base, { method: 'POST', headers: { ...headers, 'x-csrf-token': '' }, body: JSON.stringify(input) });
    expect(csrf.status).toBe(403);
    expect(await csrf.json()).toMatchObject({ code: 'CSRF_REJECTED', message: expect.any(String) });
    for (const invalid of [
      { ...input, actorUserId: userId }, { ...input, employeeId: 'invalid' },
      { ...input, plannedReturnAt: '2027-02-30T12:00:00Z' },
      { ...input, plannedReturnAt: '2099-01-15T14:30:00' },
      { ...input, plannedReturnAt: '2000-01-01T00:00:00Z', requestId: randomUUID() },
    ]) {
      const response = await fetch(base, { method: 'POST', headers, body: JSON.stringify(invalid) });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.any(String) });
    }
    const response = await fetch(base, { method: 'POST', headers, body: JSON.stringify(input) });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ equipmentId, operationId, status: 'ISSUED' });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: equipmentId },
      data: expect.objectContaining({ employeeId, roomId: null, warehouseId: null, status: 'ISSUED' }),
    }));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      equipmentId, actorUserId: userId, type: 'ISSUE', fromLocationId: roomId,
      fromLocationLabel: '101', toLocationId: employeeId, toLocationLabel: 'Иванов Иван',
      statusBefore: 'AVAILABLE', statusAfter: 'ISSUED', plannedReturnAt: new Date(input.plannedReturnAt),
    }) }));
  });

  it('returns a safe uniform error for unexpected failures in the new endpoints', async () => {
    Object.defineProperty(app.get(PrismaService), 'employee', {
      configurable: true, value: { findMany: vi.fn().mockRejectedValue(new Error('private database detail')) },
    });
    const authenticated = await login();
    const response = await fetch(`${url}/api/equipment-issue/employees`, { headers: { cookie: authenticated.cookie } });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'Не удалось выполнить запрос. Повторите попытку позже.' });
  });

  it('reports a PostgreSQL deadlock during raw issue locking as a concurrent modification', async () => {
    Object.defineProperty(app.get(PrismaService), '$transaction', {
      configurable: true,
      value: vi.fn().mockRejectedValue(new Prisma.PrismaClientKnownRequestError('transaction conflict', {
        code: 'P2010', clientVersion: '7.10.1',
        meta: { driverAdapterError: { cause: { kind: 'TransactionWriteConflict', originalCode: '40P01' } } },
      })),
    });
    const authenticated = await login();
    const response = await fetch(`${url}/api/equipment/${equipmentId}/issue`, {
      method: 'POST',
      headers: { cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token, 'content-type': 'application/json' },
      body: JSON.stringify({ employeeId, plannedReturnAt: '2099-01-01T00:00:00Z', requestId: randomUUID() }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'CONCURRENT_MODIFICATION', message: expect.any(String) });
  });

  it('does not claim a confirmed conflict when Prisma reports an expired transaction', async () => {
    Object.defineProperty(app.get(PrismaService), '$transaction', {
      configurable: true,
      value: vi.fn().mockRejectedValue(new Prisma.PrismaClientKnownRequestError('transaction expired', {
        code: 'P2028', clientVersion: '7.10.1',
        meta: { operation: 'query', timeout: 5000, timeTaken: 6000 },
      })),
    });
    const authenticated = await login();
    const response = await fetch(`${url}/api/equipment/${equipmentId}/issue`, {
      method: 'POST',
      headers: { cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token, 'content-type': 'application/json' },
      body: JSON.stringify({ employeeId, plannedReturnAt: '2099-01-01T00:00:00Z', requestId: randomUUID() }),
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: 'INTERNAL_ERROR', message: expect.any(String) });
  });

  it('enforces issue permissions, employee linkage and CSRF on both routes', async () => {
    const list = vi.fn().mockResolvedValue([]);
    const transaction = vi.fn();
    Object.defineProperty(app.get(PrismaService), 'employee', { configurable: true, value: { findMany: list } });
    Object.defineProperty(app.get(PrismaService), '$transaction', { configurable: true, value: transaction });
    const authenticated = await login();
    const headers = { cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token, 'content-type': 'application/json' };
    const listUrl = `${url}/api/equipment-issue/employees`;
    const issueUrl = `${url}/api/equipment/${equipmentId}/issue`;
    const post = () => fetch(issueUrl, { method: 'POST', headers, body: JSON.stringify({ employeeId, plannedReturnAt: '2099-01-01T00:00:00Z', requestId: randomUUID() }) });
    user.roles = [{ role: { name: 'Ответственный за оргтехнику' } }];
    expect((await fetch(listUrl, { headers })).status).toBe(200);
    for (const role of ['Бухгалтер', 'Сотрудник']) {
      user.roles = [{ role: { name: role } }];
      const get = await fetch(listUrl, { headers });
      const issue = await post();
      expect(get.status).toBe(403);
      expect(issue.status).toBe(403);
      expect(await get.json()).toMatchObject({ code: 'FORBIDDEN' });
      expect(await issue.json()).toMatchObject({ code: 'FORBIDDEN' });
    }
    user.roles = [{ role: { name: 'Администратор' } }, { role: { name: 'Сотрудник' } }];
    user.employeeId = null;
    user.employee = null;
    expect((await fetch(listUrl, { headers })).status).toBe(403);
    expect((await post()).status).toBe(403);
    expect(transaction).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('rejects stale employee and unavailable equipment without writing', async () => {
    const lock = vi.fn();
    const update = vi.fn();
    const create = vi.fn();
    const transaction = vi.fn(async (callback: (client: unknown) => Promise<unknown>) =>
      callback({
        $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) =>
          strings.join('').includes('pg_advisory_xact_lock') || strings.join('').includes('equipment_issue_request')
            ? Promise.resolve([]) : lock(strings, ...values),
        equipmentIssueRequest: issueRequests, equipment: { update }, operation: { create },
      }));
    Object.defineProperty(app.get(PrismaService), '$transaction', { configurable: true, value: transaction });
    const authenticated = await login();
    const headers = { cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token, 'content-type': 'application/json' };
    const post = () => fetch(`${url}/api/equipment/${equipmentId}/issue`, {
      method: 'POST', headers, body: JSON.stringify({ employeeId, plannedReturnAt: '2099-01-01T00:00:00Z', requestId: randomUUID() }),
    });
    lock.mockResolvedValueOnce([]);
    let response = await post();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'EMPLOYEE_NOT_FOUND' });
    lock.mockResolvedValueOnce([{ id: employeeId, working: false }]);
    response = await post();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'EMPLOYEE_NOT_WORKING' });
    lock.mockResolvedValueOnce([{ id: employeeId, working: true }]).mockResolvedValueOnce([]);
    response = await post();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'EQUIPMENT_NOT_FOUND' });
    lock.mockResolvedValueOnce([{ id: employeeId, working: true }])
      .mockResolvedValueOnce([{ id: equipmentId, available: true, functional: false }]);
    response = await post();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'EQUIPMENT_NOT_AVAILABLE' });
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('returns a uniform error for malformed JSON on the issue endpoint', async () => {
    const authenticated = await login();
    const response = await fetch(`${url}/api/equipment/${equipmentId}/issue`, {
      method: 'POST',
      headers: { cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token, 'content-type': 'application/json' },
      body: '{',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: 'VALIDATION_ERROR', message: expect.any(String) });
  });

  it('returns a CSRF token bound to the verified session and rejects another session token', async () => {
    const anonymous = await token();
    const loginResponse = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: {
        cookie: anonymous.cookie, origin, 'x-csrf-token': anonymous.token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ username: 'Admin', password }),
    });
    expect(loginResponse.status).toBe(200);
    const firstCookie = getCookie(loginResponse);
    const verified = await fetch(`${url}/api/auth/session`, { headers: { cookie: firstCookie } });
    const firstToken = verified.headers.get('x-csrf-token');
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ id: userId, username: 'Admin', roles: ['Администратор'] });
    expect(firstToken).not.toBeNull();
    if (!firstToken) throw new Error('Verified session did not return a CSRF token');
    expect(firstToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verified.headers.get('cache-control')).toContain('no-store');
    expect((await token(firstCookie)).token).toBe(firstToken);

    const second = await login();
    expect(second.token).not.toBe(firstToken);
    const create = vi.fn();
    Object.defineProperty(app.get(PrismaService), 'room', { configurable: true, value: { create } });
    const mismatched = await fetch(`${url}/api/equipment-registration-locations/rooms`, {
      method: 'POST',
      headers: {
        cookie: second.cookie, origin, 'x-csrf-token': firstToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: '101' }),
    });
    expect(mismatched.status).toBe(403);
    expect(await mismatched.json()).toMatchObject({ code: 'CSRF_REJECTED' });
    expect(create).not.toHaveBeenCalled();
    const unauthenticated = await fetch(`${url}/api/auth/session`);
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get('x-csrf-token')).toBeNull();
  });

  it('lists active locations and creates them only for authorized roles', async () => {
    const roomId = randomUUID();
    const warehouseId = randomUUID();
    const roomFindMany = vi.fn().mockResolvedValue([{ id: roomId, name: '101' }]);
    const warehouseFindMany = vi.fn().mockResolvedValue([]);
    const roomCreate = vi.fn().mockResolvedValue({ id: roomId, name: '102' });
    const warehouseCreate = vi.fn().mockResolvedValue({ id: warehouseId, name: 'Основной' });
    const prisma = app.get(PrismaService);
    Object.defineProperty(prisma, 'room', { configurable: true, value: { findMany: roomFindMany, create: roomCreate } });
    Object.defineProperty(prisma, 'warehouse', { configurable: true, value: { findMany: warehouseFindMany, create: warehouseCreate } });
    expect((await fetch(`${url}/api/equipment-registration-locations`)).status).toBe(401);
    const authenticated = await login();
    const headers = { cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token, 'content-type': 'application/json' };
    const base = `${url}/api/equipment-registration-locations`;

    const list = await fetch(base, { headers });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ rooms: [{ id: roomId, name: '101' }], warehouses: [] });
    expect(roomFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { isActive: true } }));
    expect(warehouseFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { isActive: true } }));
    const room = await fetch(`${base}/rooms`, { method: 'POST', headers, body: JSON.stringify({ name: '  102  ' }) });
    expect(room.status).toBe(201);
    expect(await room.json()).toEqual({ id: roomId, name: '102' });
    expect(roomCreate).toHaveBeenCalledWith(expect.objectContaining({ data: { name: '102' } }));
    user.roles = [{ role: { name: 'Ответственный за оргтехнику' } }];
    const warehouse = await fetch(`${base}/warehouses`, { method: 'POST', headers, body: JSON.stringify({ name: 'Основной' }) });
    expect(warehouse.status).toBe(201);
    user.roles = [{ role: { name: 'Бухгалтер' } }];
    expect((await fetch(base, { headers })).status).toBe(200);
    expect((await fetch(`${base}/rooms`, { method: 'POST', headers, body: JSON.stringify({ name: '103' }) })).status).toBe(403);
    user.roles = [{ role: { name: 'Сотрудник' } }];
    expect((await fetch(base, { headers })).status).toBe(403);
    expect((await fetch(`${base}/warehouses`, { method: 'POST', headers, body: JSON.stringify({ name: 'Другой' }) })).status).toBe(403);
    user.roles.push({ role: { name: 'Администратор' } });
    user.employeeId = null;
    user.employee = null;
    expect((await fetch(base, { headers })).status).toBe(403);
    expect(roomCreate).toHaveBeenCalledTimes(1);
  });

  it('validates location names, maps duplicates and database failures, and checks CSRF', async () => {
    const roomCreate = vi.fn();
    Object.defineProperty(app.get(PrismaService), 'room', {
      configurable: true, value: { create: roomCreate },
    });
    const authenticated = await login();
    const base = `${url}/api/equipment-registration-locations/rooms`;
    const headers = { cookie: authenticated.cookie, origin, 'x-csrf-token': authenticated.token, 'content-type': 'application/json' };
    const post = (body: unknown) => fetch(base, { method: 'POST', headers, body: JSON.stringify(body) });
    expect((await post({ name: '   ' })).status).toBe(400);
    expect((await post({ name: 'а'.repeat(101) })).status).toBe(400);
    expect((await post({ name: '101', isActive: false })).status).toBe(400);
    expect((await fetch(base, { method: 'POST', headers: { cookie: authenticated.cookie, origin }, body: '{}' })).status).toBe(403);
    expect((await fetch(base, {
      method: 'POST', headers: { ...headers, origin: 'https://other.example' }, body: JSON.stringify({ name: '101' }),
    })).status).toBe(403);
    roomCreate.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: '7.10.1' }));
    expect((await post({ name: '101' })).status).toBe(409);
    roomCreate.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('unavailable', { code: 'P1001', clientVersion: '7.10.1' }));
    const unavailable = await post({ name: '101' });
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ code: 'DATABASE_UNAVAILABLE' });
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
