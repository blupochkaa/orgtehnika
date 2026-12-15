import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Prisma, SecurityEventType } from '@prisma/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../src/auth.service.js';
import { LoginAttemptLimiter } from '../src/login-attempt-limiter.js';
import { PrismaService } from '../src/prisma.service.js';
import { verifyPassword } from '../src/password.js';

vi.mock('../src/password.js', () => ({
  hashPassword: vi.fn().mockResolvedValue('test-hash'),
  verifyPassword: vi.fn(),
}));

const source = '192.0.2.1';
const password = 'correct-test-password';
const userId = randomUUID();
const employeeId = randomUUID();

function user(roles: string[] = ['Администратор']) {
  return {
    id: userId,
    username: 'User',
    passwordHash: 'stored-test-hash',
    isBlocked: false,
    employeeId,
    employee: { id: employeeId },
    roles: roles.map((name) => ({ role: { name } })),
  };
}

function errorStatus(error: unknown, status: number, code: string): void {
  expect(error).toMatchObject({
    response: expect.objectContaining({ code }),
    status,
  });
}

async function failure(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error('Expected request to fail');
}

describe('authentication service', () => {
  let prisma: PrismaService;
  let service: AuthService;
  let lookup: ReturnType<typeof vi.fn>;
  let raw: ReturnType<typeof vi.fn>;
  let writeEvent: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://127.0.0.1/auth_test');
    prisma = new PrismaService();
    lookup = vi.fn().mockResolvedValue(user());
    raw = vi.fn((strings: TemplateStringsArray, value: string) => {
      if (strings.join('').includes('"normalized"')) {
        return Promise.resolve([{ normalized: value.toLowerCase() }]);
      }
      return Promise.resolve([{ id: userId }]);
    });
    writeEvent = vi.fn().mockResolvedValue({});
    Object.defineProperty(prisma, '$queryRaw', { value: raw, configurable: true });
    Object.defineProperty(prisma, 'user', { value: { findUnique: lookup }, configurable: true });
    Object.defineProperty(prisma, 'securityEvent', { value: { create: writeEvent }, configurable: true });
    vi.mocked(verifyPassword).mockResolvedValue(true);
    service = new AuthService(prisma, new LoginAttemptLimiter());
    await service.onModuleInit();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('authenticates with normalized lookup and returns roles without password data', async () => {
    const identity = await service.authenticate('USER', password, source);
    expect(identity).toEqual({ id: userId, username: 'User', roles: ['Администратор'], employeeId });
    expect(raw).toHaveBeenCalledTimes(2);
    expect(raw.mock.calls[0][1]).toBe('USER');
    expect(raw.mock.calls[1][1]).toBe('user');
    expect(JSON.stringify(identity)).not.toContain('stored-test-hash');
  });

  it('returns the same 401 for a missing user, wrong password and blocked user', async () => {
    raw.mockResolvedValueOnce([{ normalized: 'missing' }]).mockResolvedValueOnce([]);
    const missing = await failure(() => service.authenticate('missing', password, source));
    vi.mocked(verifyPassword).mockResolvedValueOnce(false);
    const wrong = await failure(() => service.authenticate('user', password, source));
    lookup.mockResolvedValueOnce({ ...user(), isBlocked: true });
    const blocked = await failure(() => service.authenticate('blocked', password, source));

    for (const result of [missing, wrong, blocked]) {
      errorStatus(result, 401, 'INVALID_CREDENTIALS');
    }
    expect(missing).toMatchObject({ response: expect.objectContaining({ message: expect.any(String) }) });
    expect((missing as { response: unknown }).response).toEqual((wrong as { response: unknown }).response);
    expect((wrong as { response: unknown }).response).toEqual((blocked as { response: unknown }).response);
    expect(writeEvent).toHaveBeenCalledTimes(3);
    expect(writeEvent.mock.calls[0][0].data.type).toBe(SecurityEventType.FAILED_AUTHENTICATION);
    expect(JSON.stringify(writeEvent.mock.calls)).not.toContain(password);
  });

  it('checks employee association only after valid credentials, even with other roles', async () => {
    lookup.mockResolvedValue({ ...user(['Сотрудник', 'Администратор']), employeeId: null, employee: null });
    vi.mocked(verifyPassword).mockResolvedValueOnce(false);
    errorStatus(await failure(() => service.authenticate('user', password, source)), 401, 'INVALID_CREDENTIALS');
    errorStatus(await failure(() => service.authenticate('user', password, source)), 403, 'FORBIDDEN');
    expect(writeEvent.mock.calls[1][0].data.type).toBe(SecurityEventType.UNAUTHORIZED_ACCESS);
  });

  it('rechecks block status, roles and employee association for every session request', async () => {
    expect((await service.currentUser(userId, source)).roles).toEqual(['Администратор']);
    lookup.mockResolvedValueOnce({ ...user(), isBlocked: true });
    errorStatus(await failure(() => service.currentUser(userId, source)), 401, 'UNAUTHENTICATED');
    lookup.mockResolvedValueOnce({ ...user(['Сотрудник', 'Администратор']), employee: null });
    errorStatus(await failure(() => service.currentUser(userId, source)), 403, 'FORBIDDEN');
    lookup.mockResolvedValueOnce({ ...user(['Сотрудник', 'Администратор']), employee: { id: randomUUID() } });
    errorStatus(await failure(() => service.currentUser(userId, source)), 403, 'FORBIDDEN');
    lookup.mockResolvedValueOnce(user(['Бухгалтер']));
    expect((await service.currentUser(userId, source)).roles).toEqual(['Бухгалтер']);
    expect(lookup).toHaveBeenCalledTimes(5);
  });

  it('applies equipment access rules to verified users with single or combined roles', async () => {
    const cases: Array<{ roles: string[]; read: 'all' | 'own' | null; register: boolean }> = [
      { roles: ['Администратор'], read: 'all', register: true },
      { roles: ['Ответственный за оргтехнику'], read: 'all', register: true },
      { roles: ['Бухгалтер'], read: 'all', register: false },
      { roles: ['Сотрудник'], read: 'own', register: false },
      { roles: ['Сотрудник', 'Бухгалтер'], read: 'all', register: false },
      { roles: ['Сотрудник', 'Администратор'], read: 'all', register: true },
      { roles: [], read: null, register: false },
    ];
    for (const testCase of cases) {
      lookup.mockResolvedValueOnce(user(testCase.roles));
      const identity = await service.currentUser(userId, source);
      if (testCase.read) {
        expect(await service.equipmentAccess(identity, 'read', source)).toBe(testCase.read);
      } else {
        errorStatus(await failure(() => service.equipmentAccess(identity, 'read', source)), 403, 'FORBIDDEN');
      }
      if (testCase.register) {
        expect(await service.equipmentAccess(identity, 'register', source)).toBe('all');
      } else {
        errorStatus(await failure(() => service.equipmentAccess(identity, 'register', source)), 403, 'FORBIDDEN');
      }
    }
    expect(writeEvent).toHaveBeenCalledTimes(5);
  });

  it('does not allow a correct password to bypass five failures for normalized login', async () => {
    vi.mocked(verifyPassword).mockResolvedValue(false);
    for (let i = 0; i < 5; i += 1) {
      errorStatus(await failure(() => service.authenticate('UsEr', password, source)), 401, 'INVALID_CREDENTIALS');
    }
    vi.mocked(verifyPassword).mockResolvedValue(true);
    errorStatus(await failure(() => service.authenticate('user', password, source)), 429, 'TOO_MANY_ATTEMPTS');
    expect(verifyPassword).toHaveBeenCalledTimes(5);
  });

  it('returns 503 for database outages without counting them as failed credentials', async () => {
    const outage = new Prisma.PrismaClientInitializationError('unavailable', 'test');
    raw.mockRejectedValueOnce(outage);
    errorStatus(await failure(() => service.authenticate('user', password, source)), 503, 'DATABASE_UNAVAILABLE');
    expect(writeEvent).not.toHaveBeenCalled();

    lookup.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('unavailable', {
      code: 'P1001', clientVersion: 'test',
    }));
    errorStatus(await failure(() => service.currentUser(userId, source)), 503, 'DATABASE_UNAVAILABLE');
    expect(await service.authenticate('user', password, source)).toMatchObject({ id: userId });
  });

  it('maps Prisma raw-query connection failures to 503 without masking other raw-query errors', async () => {
    const outage = new Prisma.PrismaClientKnownRequestError('raw query failed', {
      code: 'P2010', clientVersion: 'test',
      meta: { driverAdapterError: { cause: { kind: 'DatabaseNotReachable' } } },
    });
    raw.mockRejectedValueOnce(outage);
    errorStatus(await failure(() => service.authenticate('user', password, source)), 503, 'DATABASE_UNAVAILABLE');
    const other = new Prisma.PrismaClientKnownRequestError('raw query failed', {
      code: 'P2010', clientVersion: 'test',
      meta: { driverAdapterError: { cause: { kind: 'QueryError' } } },
    });
    raw.mockRejectedValueOnce(other);
    await expect(service.authenticate('user', password, source)).rejects.toBe(other);
  });

  it('does not count a database outage during credential lookup as a failed password', async () => {
    const outage = new Prisma.PrismaClientKnownRequestError('unavailable', {
      code: 'P1017', clientVersion: 'test',
    });
    for (let i = 0; i < 6; i += 1) {
      lookup.mockRejectedValueOnce(outage);
      errorStatus(await failure(() => service.authenticate('user', password, source)), 503, 'DATABASE_UNAVAILABLE');
    }
    expect(await service.authenticate('user', password, source)).toMatchObject({ id: userId });
  });

  it('propagates database errors that are not connection errors', async () => {
    const error = new Prisma.PrismaClientKnownRequestError('unexpected query error', {
      code: 'P2002', clientVersion: 'test',
    });
    raw.mockRejectedValueOnce(error);
    await expect(service.authenticate('user', password, source)).rejects.toBe(error);
  });

  it('records CSRF rejection distinctly without recording tokens or cookies', async () => {
    await service.recordCsrfRejection(source, userId);
    expect(writeEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: SecurityEventType.UNAUTHORIZED_ACCESS,
        description: 'CSRF_REJECTED',
        sourceIp: source,
        userId,
      }),
    });
  });

  it('preserves denial and logs no secrets when the security event cannot be saved', async () => {
    const logger = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    writeEvent.mockRejectedValueOnce(new Error(`sensitive ${password}`));
    vi.mocked(verifyPassword).mockResolvedValue(false);
    errorStatus(await failure(() => service.authenticate('user', password, source)), 401, 'INVALID_CREDENTIALS');
    expect(logger).toHaveBeenCalledOnce();
    expect(JSON.stringify(logger.mock.calls)).not.toContain(password);
  });

  it('rejects invalid usernames before creating a limiter entry or querying the database', async () => {
    for (const username of ['', 'a'.repeat(101), '\u0000', '\ud800', 123]) {
      errorStatus(await failure(() => service.authenticate(username, password, source)), 400, 'VALIDATION_ERROR');
    }
    expect(raw).not.toHaveBeenCalled();
  });
});
