import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EquipmentStatus, LocationType, OperationType, Prisma } from '@prisma/client';
import type { Equipment } from '@prisma/client';
import { getEquipmentCurrentLocation } from './equipment-location.js';
import { PrismaService } from './prisma.service.js';

const DATABASE_CONNECTION_ERROR_CODES = new Set(['P1001', 'P1002', 'P1017']);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type OperationRecord = Prisma.OperationGetPayload<{}>;
type EquipmentOperationDetails = Pick<
  OperationRecord,
  | 'id'
  | 'type'
  | 'occurredAt'
  | 'actorUserId'
  | 'fromLocationType'
  | 'fromLocationId'
  | 'fromLocationLabel'
  | 'toLocationType'
  | 'toLocationId'
  | 'toLocationLabel'
  | 'statusBefore'
  | 'statusAfter'
  | 'technicalStateBefore'
  | 'technicalStateAfter'
  | 'nameBefore'
  | 'nameAfter'
  | 'typeBefore'
  | 'typeAfter'
  | 'descriptionBefore'
  | 'descriptionAfter'
  | 'reason'
  | 'comment'
  | 'plannedReturnAt'
  | 'repairResult'
  | 'writeoffDecisionId'
>;

type WriteoffDecisionDetails = Pick<
  Prisma.WriteoffDecisionGetPayload<{}>,
  'id' | 'reason' | 'decidedAt' | 'approvedByUserId'
>;

export type EquipmentDetailsResponse = Equipment & {
  currentLocation: string | null;
  operations: EquipmentOperationDetails[];
  writeoffDecision: WriteoffDecisionDetails | null;
};

export interface EmployeeEquipmentDetailsResponse {
  id: string;
  inventoryNumber: string;
  name: string;
  type: string;
  status: EquipmentStatus;
  technicalState: Equipment['technicalState'];
  currentLocation: string | null;
  registeredAt: Date;
  operations: Array<{
    id: string;
    type: OperationType;
    occurredAt: Date;
    plannedReturnAt: Date | null;
  }>;
}

@Injectable()
export class EquipmentDetailsService {
  constructor(private readonly prisma: PrismaService) {}

  async getForEmployee(id: string, employeeId: string): Promise<EmployeeEquipmentDetailsResponse> {
    validateEquipmentId(id);
    try {
      const equipment = await this.prisma.equipment.findFirst({
        where: { id, employeeId, status: EquipmentStatus.ISSUED },
        select: {
          id: true,
          inventoryNumber: true,
          name: true,
          type: true,
          status: true,
          technicalState: true,
          registeredAt: true,
          employee: { select: { surname: true, firstName: true, patronymic: true } },
          operations: {
            where: {
              OR: [
                { type: OperationType.ISSUE, toLocationType: LocationType.EMPLOYEE, toLocationId: employeeId },
                { type: OperationType.RETURN, fromLocationType: LocationType.EMPLOYEE, fromLocationId: employeeId },
              ],
            },
            orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }],
            select: { id: true, type: true, occurredAt: true, plannedReturnAt: true },
          },
        },
      });
      if (!equipment) {
        throw equipmentNotFound();
      }
      return {
        id: equipment.id,
        inventoryNumber: equipment.inventoryNumber,
        name: equipment.name,
        type: equipment.type,
        status: equipment.status,
        technicalState: equipment.technicalState,
        registeredAt: equipment.registeredAt,
        currentLocation: getEquipmentCurrentLocation({
          room: null, warehouse: null, employee: equipment.employee, repairOrganization: null,
        }),
        operations: equipment.operations.map((operation) => ({
          id: operation.id,
          type: operation.type,
          occurredAt: operation.occurredAt,
          plannedReturnAt: operation.type === OperationType.RETURN ? null : operation.plannedReturnAt,
        })),
      };
    } catch (error) {
      throwDatabaseError(error);
    }
  }

  async getById(id: string): Promise<EquipmentDetailsResponse> {
    validateEquipmentId(id);

    try {
      const equipment = await this.prisma.equipment.findUnique({
        where: { id },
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
          operations: {
            orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }],
          },
          writeoffDecision: {
            select: {
              id: true,
              reason: true,
              decidedAt: true,
              approvedByUserId: true,
            },
          },
        },
      });

      if (!equipment) {
        throw equipmentNotFound();
      }

      const {
        room,
        warehouse,
        employee,
        repairOrganization,
        operations,
        writeoffDecision,
        ...equipmentFields
      } = equipment;

      return {
        ...equipmentFields,
        currentLocation:
          equipment.status === EquipmentStatus.WRITTEN_OFF
            ? null
            : getEquipmentCurrentLocation({
                room,
                warehouse,
                employee,
                repairOrganization,
              }),
        operations: operations.map(toEquipmentOperationDetails),
        writeoffDecision,
      };
    } catch (error) {
      throwDatabaseError(error);
    }
  }
}

function validateEquipmentId(id: string): void {
  if (!UUID_PATTERN.test(id)) {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: 'Некорректный идентификатор оборудования.',
    });
  }
}

function equipmentNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'EQUIPMENT_NOT_FOUND',
    message: 'Оборудование не найдено.',
  });
}

function throwDatabaseError(error: unknown): never {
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

function toEquipmentOperationDetails(
  operation: OperationRecord,
): EquipmentOperationDetails {
  return {
    id: operation.id,
    type: operation.type,
    occurredAt: operation.occurredAt,
    actorUserId: operation.actorUserId,
    fromLocationType: operation.fromLocationType,
    fromLocationId: operation.fromLocationId,
    fromLocationLabel: operation.fromLocationLabel,
    toLocationType: operation.toLocationType,
    toLocationId: operation.toLocationId,
    toLocationLabel: operation.toLocationLabel,
    statusBefore: operation.statusBefore,
    statusAfter: operation.statusAfter,
    technicalStateBefore: operation.technicalStateBefore,
    technicalStateAfter: operation.technicalStateAfter,
    nameBefore: operation.nameBefore,
    nameAfter: operation.nameAfter,
    typeBefore: operation.typeBefore,
    typeAfter: operation.typeAfter,
    descriptionBefore: operation.descriptionBefore,
    descriptionAfter: operation.descriptionAfter,
    reason: operation.reason,
    comment: operation.comment,
    plannedReturnAt: operation.plannedReturnAt,
    repairResult: operation.repairResult,
    writeoffDecisionId: operation.writeoffDecisionId,
  };
}
