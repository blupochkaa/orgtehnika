import { Prisma } from '@prisma/client';
import { isValidUsername } from './auth-input.js';
import { hashPassword } from './password.js';
import type { PrismaService } from './prisma.service.js';

export async function createFirstAdmin(
  prisma: PrismaService,
  username: unknown,
  password: string,
): Promise<boolean> {
  if (!isValidUsername(username)) {
    throw new TypeError('Invalid username');
  }
  const passwordHash = await hashPassword(password);

  return prisma.$transaction(async (transaction) => {
    // Future user-creation mechanisms must acquire this same transaction-level lock.
    const lock = await transaction.$queryRaw<{ locked: boolean }[]>`
      SELECT true AS locked FROM pg_advisory_xact_lock(1330792276, 1)
    `;
    if (lock.length !== 1 || !lock[0].locked) {
      throw new Error('Failed to acquire the user creation lock');
    }
    if (await transaction.user.count() > 0) {
      return false;
    }
    const role = await transaction.role.findUnique({
      where: { name: 'Администратор' },
      select: { id: true },
    });
    if (!role) {
      throw new Error('Administrator role is missing');
    }
    const user = await transaction.user.create({
      data: { username, passwordHash, isBlocked: false },
      select: { id: true },
    });
    await transaction.userRole.create({ data: { userId: user.id, roleId: role.id } });
    return true;
  }, {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    // The lock wait must not inherit Prisma's short default transaction timeout.
    timeout: 2_147_483_647,
  });
}
