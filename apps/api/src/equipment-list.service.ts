import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  EquipmentStatus,
  Prisma,
  type TechnicalState,
} from '@prisma/client';
import { PrismaService } from './prisma.service.js';

const PAGE_SIZE_DEFAULT = 20;
const PAGE_SIZE_MAX = 100;
const EQUIPMENT_STATUSES = new Set<string>(Object.values(EquipmentStatus));
const DATABASE_CONNECTION_ERROR_CODES = new Set(['P1001', 'P1002', 'P1017']);

export interface EquipmentListItem {
  inventoryNumber: string;
  name: string;
  type: string;
  status: EquipmentStatus;
  technicalState: TechnicalState;
  currentLocation: string | null;
  registeredAt: Date;
}

export interface EquipmentListResponse {
  items: EquipmentListItem[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

@Injectable()
export class EquipmentListService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: Record<string, unknown>): Promise<EquipmentListResponse> {
    const page = parsePositiveInteger(query, 'page', 1);
    const pageSize = parsePositiveInteger(
      query,
      'pageSize',
      PAGE_SIZE_DEFAULT,
    );
    if (pageSize > PAGE_SIZE_MAX) {
      throw invalidQueryParameter('pageSize');
    }

    const offset = (page - 1) * pageSize;
    if (!Number.isSafeInteger(offset)) {
      throw invalidQueryParameter('page');
    }

    const search = parseOptionalString(query, 'search');
    const status = parseOptionalString(query, 'status');
    if (status !== undefined && !isEquipmentStatus(status)) {
      throw invalidQueryParameter('status');
    }

    const type = parseOptionalString(query, 'type');
    const sortBy = parseOptionalString(query, 'sortBy') ?? 'registeredAt';
    if (sortBy !== 'registeredAt' && sortBy !== 'inventoryNumber') {
      throw invalidQueryParameter('sortBy');
    }

    const sortOrder = parseOptionalString(query, 'sortOrder') ?? 'desc';
    if (sortOrder !== 'asc' && sortOrder !== 'desc') {
      throw invalidQueryParameter('sortOrder');
    }

    const where: Prisma.EquipmentWhereInput = {};
    if (search) {
      where.OR = [
        {
          inventoryNumber: {
            contains: search,
            mode: 'insensitive',
          },
        },
        {
          name: {
            contains: search,
            mode: 'insensitive',
          },
        },
      ];
    }
    if (status !== undefined) {
      where.status = status;
    }
    if (type !== undefined) {
      where.type = type;
    }

    const orderBy: Prisma.EquipmentOrderByWithRelationInput[] =
      sortBy === 'registeredAt'
        ? [{ registeredAt: sortOrder }, { id: 'asc' }]
        : [{ inventoryNumber: sortOrder }, { id: 'asc' }];

    try {
      const [rows, totalItems] = await Promise.all([
        this.prisma.equipment.findMany({
          where,
          orderBy,
          skip: offset,
          take: pageSize,
          include: {
            room: { select: { name: true } },
            warehouse: { select: { name: true } },
            employee: {
              select: {
                surname: true,
                firstName: true,
                patronymic: true,
              },
            },
            repairOrganization: { select: { name: true } },
          },
        }),
        this.prisma.equipment.count({ where }),
      ]);

      return {
        items: rows.map((row) => ({
          inventoryNumber: row.inventoryNumber,
          name: row.name,
          type: row.type,
          status: row.status,
          technicalState: row.technicalState,
          currentLocation: this.currentLocation(row),
          registeredAt: row.registeredAt,
        })),
        page,
        pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / pageSize),
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientInitializationError ||
        (error instanceof Prisma.PrismaClientKnownRequestError &&
          DATABASE_CONNECTION_ERROR_CODES.has(error.code))
      ) {
        throw new ServiceUnavailableException({
          code: 'DATABASE_UNAVAILABLE',
          message: 'База данных временно недоступна. Повторите попытку позже.',
        });
      }

      throw error;
    }
  }

  private currentLocation(
    equipment: Prisma.EquipmentGetPayload<{
      include: {
        room: { select: { name: true } };
        warehouse: { select: { name: true } };
        employee: {
          select: {
            surname: true;
            firstName: true;
            patronymic: true;
          };
        };
        repairOrganization: { select: { name: true } };
      };
    }>,
  ): string | null {
    if (equipment.room) {
      return `Кабинет: ${equipment.room.name}`;
    }
    if (equipment.warehouse) {
      return `Склад: ${equipment.warehouse.name}`;
    }
    if (equipment.employee) {
      const employeeName = [
        equipment.employee.surname,
        equipment.employee.firstName,
        equipment.employee.patronymic,
      ]
        .filter((part): part is string => part !== null)
        .join(' ');
      return `Сотрудник: ${employeeName}`;
    }
    if (equipment.repairOrganization) {
      return `Ремонтная организация: ${equipment.repairOrganization.name}`;
    }

    return null;
  }
}

function parsePositiveInteger(
  query: Record<string, unknown>,
  parameter: string,
  defaultValue: number,
): number {
  const value = query[parameter];
  if (value === undefined) {
    return defaultValue;
  }

  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw invalidQueryParameter(parameter);
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw invalidQueryParameter(parameter);
  }

  return parsed;
}

function parseOptionalString(
  query: Record<string, unknown>,
  parameter: string,
): string | undefined {
  const value = query[parameter];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw invalidQueryParameter(parameter);
  }

  return value;
}

function invalidQueryParameter(parameter: string): BadRequestException {
  return new BadRequestException({
    code: 'VALIDATION_ERROR',
    message: `Некорректный параметр списка: ${parameter}.`,
  });
}

function isEquipmentStatus(value: string): value is EquipmentStatus {
  return EQUIPMENT_STATUSES.has(value);
}
