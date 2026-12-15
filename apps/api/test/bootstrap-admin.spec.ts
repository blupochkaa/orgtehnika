import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFirstAdmin } from '../src/bootstrap-admin.js';
import { hashPassword } from '../src/password.js';
import { PrismaService } from '../src/prisma.service.js';

vi.mock('../src/password.js', () => ({
  hashPassword: vi.fn().mockResolvedValue('test-hash'),
}));

describe('first administrator bootstrap', () => {
  let prisma: PrismaService;
  const id = randomUUID();
  const roleId = randomUUID();
  let calls: string[];
  let tx: {
    $queryRaw: ReturnType<typeof vi.fn>;
    user: { count: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> };
    role: { findUnique: ReturnType<typeof vi.fn> };
    userRole: { create: ReturnType<typeof vi.fn> };
  };
  let transaction: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', 'postgresql://127.0.0.1/auth_test');
    prisma = new PrismaService();
    calls = [];
    tx = {
      $queryRaw: vi.fn(async () => { calls.push('lock'); return [{ locked: true }]; }),
      user: {
        count: vi.fn(async () => { calls.push('count'); return 0; }),
        create: vi.fn(async () => { calls.push('user'); return { id }; }),
      },
      role: {
        findUnique: vi.fn(async () => { calls.push('role'); return { id: roleId }; }),
      },
      userRole: {
        create: vi.fn(async () => { calls.push('assignment'); return {}; }),
      },
    };
    transaction = vi.fn(async (callback: (client: typeof tx) => Promise<boolean>) => callback(tx));
    Object.defineProperty(prisma, '$transaction', { value: transaction, configurable: true });
    vi.mocked(hashPassword).mockResolvedValue('test-hash');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('locks, checks users, and creates the active user and role in one transaction', async () => {
    expect(await createFirstAdmin(prisma, 'Admin', 'valid-test-password')).toBe(true);
    expect(transaction).toHaveBeenCalledOnce();
    expect(transaction.mock.calls[0][1]).toMatchObject({
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      timeout: expect.any(Number),
    });
    expect(calls).toEqual(['lock', 'count', 'role', 'user', 'assignment']);
    expect(tx.$queryRaw.mock.calls[0][0].join('')).toContain('pg_advisory_xact_lock');
    expect(tx.user.create).toHaveBeenCalledWith({
      data: { username: 'Admin', passwordHash: 'test-hash', isBlocked: false },
      select: { id: true },
    });
    expect(tx.userRole.create).toHaveBeenCalledWith({ data: { userId: id, roleId } });
  });

  it('does not create or alter any user if any user already exists', async () => {
    tx.user.count.mockResolvedValueOnce(1);
    expect(await createFirstAdmin(prisma, 'Other', 'valid-test-password')).toBe(false);
    expect(calls).toEqual(['lock']);
    expect(tx.role.findUnique).not.toHaveBeenCalled();
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.userRole.create).not.toHaveBeenCalled();
  });

  it('propagates a role assignment failure from the transaction', async () => {
    const error = new Error('role assignment failed');
    tx.userRole.create.mockRejectedValueOnce(error);
    await expect(createFirstAdmin(prisma, 'Admin', 'valid-test-password')).rejects.toBe(error);
    expect(calls).toEqual(['lock', 'count', 'role', 'user']);
  });

  it('does not create a user if the administrator role is missing', async () => {
    tx.role.findUnique.mockResolvedValueOnce(null);
    await expect(createFirstAdmin(prisma, 'Admin', 'valid-test-password'))
      .rejects.toThrow('Administrator role is missing');
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.userRole.create).not.toHaveBeenCalled();
  });

  it('rejects invalid usernames and password hashing errors before the transaction', async () => {
    for (const username of ['', 'a'.repeat(101), '\u0000', '\ud800', 123]) {
      await expect(createFirstAdmin(prisma, username, 'valid-test-password')).rejects.toThrow();
    }
    vi.mocked(hashPassword).mockRejectedValueOnce(new RangeError('Password does not meet requirements'));
    await expect(createFirstAdmin(prisma, 'Admin', 'short')).rejects.toThrow(RangeError);
    expect(transaction).not.toHaveBeenCalled();
  });
});
