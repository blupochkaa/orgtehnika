import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Post,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthGuard, type AuthenticatedRequest } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { PrismaService } from './prisma.service.js';

type Location = { id: string; name: string };

@Injectable()
export class EquipmentRegistrationLocationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<{ rooms: Location[]; warehouses: Location[] }> {
    try {
      const [rooms, warehouses] = await Promise.all([
        this.prisma.room.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
        this.prisma.warehouse.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      ]);
      return { rooms, warehouses };
    } catch (error) {
      this.throwDatabaseError(error);
    }
  }

  async create(kind: 'room' | 'warehouse', input: unknown): Promise<Location> {
    if (
      typeof input !== 'object' || input === null || Array.isArray(input)
      || Object.keys(input).length !== 1 || !('name' in input)
      || typeof input.name !== 'string'
    ) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'Укажите название кабинета или склада.' });
    }
    const name = input.name.trim();
    if (!name || Array.from(name).length > 100) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'Название должно содержать от 1 до 100 символов.' });
    }
    try {
      const select = { id: true, name: true } as const;
      return kind === 'room'
        ? await this.prisma.room.create({ data: { name }, select })
        : await this.prisma.warehouse.create({ data: { name }, select });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({ code: 'DUPLICATE_LOCATION', message: 'Кабинет или склад с таким названием уже существует.' });
      }
      this.throwDatabaseError(error);
    }
  }

  private throwDatabaseError(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientInitializationError
      || (error instanceof Prisma.PrismaClientKnownRequestError && ['P1001', 'P1002', 'P1017'].includes(error.code))
    ) {
      throw new ServiceUnavailableException({
        code: 'DATABASE_UNAVAILABLE',
        message: 'База данных временно недоступна. Повторите попытку позже.',
      });
    }
    throw error;
  }
}

@Controller('equipment-registration-locations')
@UseGuards(AuthGuard)
export class EquipmentRegistrationLocationsController {
  constructor(
    private readonly locations: EquipmentRegistrationLocationsService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  async list(@Req() request: AuthenticatedRequest): Promise<{ rooms: Location[]; warehouses: Location[] }> {
    const scope = await this.auth.equipmentAccess(request.user, 'read', request.sourceIp);
    if (scope !== 'all') {
      await this.auth.recordAccessDenial(request.sourceIp, request.user.id);
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Доступ запрещён.' });
    }
    return this.locations.list();
  }

  @Post('rooms')
  async createRoom(@Body() input: unknown, @Req() request: AuthenticatedRequest): Promise<Location> {
    await this.auth.equipmentAccess(request.user, 'register', request.sourceIp);
    return this.locations.create('room', input);
  }

  @Post('warehouses')
  async createWarehouse(@Body() input: unknown, @Req() request: AuthenticatedRequest): Promise<Location> {
    await this.auth.equipmentAccess(request.user, 'register', request.sourceIp);
    return this.locations.create('warehouse', input);
  }
}
