import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  type OnModuleInit,
} from '@nestjs/common';
import { Prisma, SecurityEventType } from '@prisma/client';
import { hashPassword, verifyPassword } from './password.js';
import { isValidUsername } from './auth-input.js';
import { PrismaService } from './prisma.service.js';
import { LoginAttemptLimiter } from './login-attempt-limiter.js';

const userSelection = {
  id: true,
  username: true,
  passwordHash: true,
  isBlocked: true,
  employeeId: true,
  employee: { select: { id: true } },
  roles: { select: { role: { select: { name: true } } } },
} as const satisfies Prisma.UserSelect;
type UserRecord = Prisma.UserGetPayload<{ select: typeof userSelection }>;

export interface AuthIdentity {
  id: string;
  username: string;
  roles: string[];
  employeeId: string | null;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private dummyHash: string | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: LoginAttemptLimiter,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyHash = await hashPassword(randomBytes(32).toString('base64url'));
  }

  async authenticate(username: unknown, password: unknown, sourceIp: string): Promise<AuthIdentity> {
    if (
      !isValidUsername(username)
      || typeof password !== 'string'
    ) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Некорректные данные для входа.',
      });
    }
    if (!this.dummyHash) {
      throw new Error('Authentication service has not been initialized');
    }
    const dummyHash = this.dummyHash;
    const normalized = await this.database(async () => {
      const result = await this.prisma.$queryRaw<{ normalized: string }[]>`
        SELECT lower(${username}::text) AS "normalized"
      `;
      if (result.length !== 1 || typeof result[0].normalized !== 'string') {
        throw new Error('Database returned an invalid normalized username');
      }
      return result[0].normalized;
    });

    const identity = await this.limiter.run(sourceIp, normalized, async () => {
      const ids = await this.database(() => this.prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM users WHERE lower(username) = ${normalized}::text
      `);
      const user = ids.length > 0 ? await this.findUser(ids[0].id) : null;
      const validPassword = await verifyPassword(password, user?.passwordHash ?? dummyHash);
      if (!user || !validPassword || user.isBlocked) {
        await this.recordEvent(SecurityEventType.FAILED_AUTHENTICATION, sourceIp, user?.id);
        return { credentialsValid: false, value: null };
      }
      if (!this.hasValidEmployeeLink(user)) {
        await this.recordAccessDenial(sourceIp, user.id);
        throw this.forbidden();
      }
      return { credentialsValid: true, value: this.identity(user) };
    });

    if (!identity) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Неверный логин или пароль.',
      });
    }
    return identity;
  }

  async currentUser(userId: string | undefined, sourceIp: string): Promise<AuthIdentity> {
    if (!userId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
      await this.recordAccessDenial(sourceIp);
      throw this.unauthenticated();
    }
    const user = await this.findUser(userId);
    if (!user || user.isBlocked) {
      await this.recordAccessDenial(sourceIp, user?.id);
      throw this.unauthenticated();
    }
    if (!this.hasValidEmployeeLink(user)) {
      await this.recordAccessDenial(sourceIp, user.id);
      throw this.forbidden();
    }
    return this.identity(user);
  }

  async recordAccessDenial(sourceIp: string, userId?: string): Promise<void> {
    await this.recordEvent(SecurityEventType.UNAUTHORIZED_ACCESS, sourceIp, userId, 'ACCESS_DENIED');
  }

  async recordCsrfRejection(sourceIp: string, userId?: string): Promise<void> {
    await this.recordEvent(SecurityEventType.UNAUTHORIZED_ACCESS, sourceIp, userId, 'CSRF_REJECTED');
  }

  async equipmentAccess(
    identity: AuthIdentity,
    action: 'read' | 'detail' | 'register' | 'issue',
    sourceIp: string,
  ): Promise<'all' | 'own'> {
    const roles = identity.roles;
    if (roles.includes('Сотрудник') && !identity.employeeId) {
      await this.recordAccessDenial(sourceIp, identity.id);
      throw this.forbidden();
    }
    if (roles.includes('Администратор') || roles.includes('Ответственный за оргтехнику')) {
      return 'all';
    }
    if (action === 'read' || action === 'detail') {
      if (roles.includes('Бухгалтер')) {
        return 'all';
      }
      if (roles.includes('Сотрудник')) {
        return 'own';
      }
    }
    await this.recordAccessDenial(sourceIp, identity.id);
    if (action === 'detail') {
      throw new NotFoundException({
        code: 'EQUIPMENT_NOT_FOUND',
        message: 'Оборудование не найдено.',
      });
    }
    throw this.forbidden();
  }

  private async findUser(id: string): Promise<UserRecord | null> {
    return this.database(() => this.prisma.user.findUnique({ where: { id }, select: userSelection }));
  }

  private hasValidEmployeeLink(user: UserRecord): boolean {
    const employeeRole = user.roles.some(({ role }) => role.name === 'Сотрудник');
    return !employeeRole || (!!user.employeeId && user.employee?.id === user.employeeId);
  }

  private identity(user: UserRecord): AuthIdentity {
    return {
      id: user.id,
      username: user.username,
      roles: user.roles.map(({ role }) => role.name),
      employeeId: user.employeeId,
    };
  }

  private async recordEvent(
    type: SecurityEventType,
    sourceIp: string,
    userId?: string,
    description?: string,
  ): Promise<void> {
    try {
      await this.prisma.securityEvent.create({
        data: { occurredAt: new Date(), type, sourceIp, userId, description },
      });
    } catch {
      this.logger.error('Failed to record a security event');
    }
  }

  private async database<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientInitializationError
        || (error instanceof Prisma.PrismaClientKnownRequestError
          && (['P1001', 'P1002', 'P1017'].includes(error.code) || isRawConnectionError(error)))
      ) {
        throw new ServiceUnavailableException({
          code: 'DATABASE_UNAVAILABLE',
          message: 'База данных временно недоступна. Повторите попытку позже.',
        });
      }

      function isRawConnectionError(error: Prisma.PrismaClientKnownRequestError): boolean {
        const adapter = error.meta?.driverAdapterError;
        if (error.code !== 'P2010' || !adapter || typeof adapter !== 'object' || !('cause' in adapter)) {
          return false;
        }
        const cause = adapter.cause;
        return !!cause && typeof cause === 'object' && 'kind' in cause && cause.kind === 'DatabaseNotReachable';
      }
      throw error;
    }
  }

  private unauthenticated(): UnauthorizedException {
    return new UnauthorizedException({
      code: 'UNAUTHENTICATED',
      message: 'Для доступа требуется авторизованная пользовательская сессия.',
    });
  }

  private forbidden(): ForbiddenException {
    return new ForbiddenException({
      code: 'FORBIDDEN',
      message: 'Доступ запрещён.',
    });
  }
}
