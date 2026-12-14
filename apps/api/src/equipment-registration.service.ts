import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  EquipmentStatus,
  LocationType,
  OperationType,
  Prisma,
  TechnicalState,
  type Equipment,
} from '@prisma/client';
import {
  validateEquipmentRegistrationInput,
  type EquipmentRegistrationInput,
} from './equipment-registration-input.js';
import { PrismaService } from './prisma.service.js';

@Injectable()
export class EquipmentRegistrationService {
  constructor(private readonly prisma: PrismaService) {}

  async register(input: unknown, userId: string): Promise<Equipment> {
    const validation = validateEquipmentRegistrationInput(input);
    if (!validation.success) {
      const details = validation.errors
        .map(({ field, code }) => `${field}: ${code}`)
        .join('; ');
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: `Некорректные данные регистрации (${details}).`,
      });
    }

    try {
      return await this.prisma.$transaction(async (transaction) => {
        const location = await this.findActiveLocation(transaction, validation.value);
        const existingEquipment = await transaction.equipment.findFirst({
          where: {
            inventoryNumber: {
              equals: validation.value.inventoryNumber,
              mode: 'insensitive',
            },
          },
          select: { id: true },
        });

        if (existingEquipment) {
          throw this.duplicateInventoryNumber();
        }

        const occurredAt = new Date();
        let equipment: Equipment;
        try {
          equipment = await transaction.equipment.create({
            data: {
              inventoryNumber: validation.value.inventoryNumber,
              name: validation.value.name,
              type: validation.value.type,
              status: EquipmentStatus.AVAILABLE,
              technicalState: TechnicalState.FUNCTIONAL,
              roomId: validation.value.cabinetId ?? null,
              warehouseId: validation.value.warehouseId ?? null,
              employeeId: null,
              repairOrganizationId: null,
              registeredAt: occurredAt,
              description: validation.value.description ?? null,
            },
          });
        } catch (error) {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
          ) {
            throw this.duplicateInventoryNumber();
          }

          throw error;
        }

        await transaction.operation.create({
          data: {
            equipmentId: equipment.id,
            actorUserId: userId,
            type: OperationType.REGISTRATION,
            occurredAt,
            toLocationType: location.type,
            toLocationId: location.id,
            toLocationLabel: location.label,
            statusAfter: EquipmentStatus.AVAILABLE,
            technicalStateAfter: TechnicalState.FUNCTIONAL,
          },
        });

        return equipment;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientInitializationError) {
        throw new ServiceUnavailableException({
          code: 'DATABASE_UNAVAILABLE',
          message: 'База данных временно недоступна. Повторите попытку позже.',
        });
      }

      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P1001', 'P1002', 'P1017'].includes(error.code)
      ) {
        throw new ServiceUnavailableException({
          code: 'DATABASE_UNAVAILABLE',
          message: 'База данных временно недоступна. Повторите попытку позже.',
        });
      }

      throw error;
    }
  }

  private async findActiveLocation(
  transaction: Prisma.TransactionClient,
  input: EquipmentRegistrationInput,
): Promise<{ type: LocationType; id: string; label: string }> {
  if (input.cabinetId !== undefined) {
    const rows = await transaction.$queryRaw<
      Array<{ id: string; name: string }>
    >`
      SELECT "id", "name"
      FROM "room"
      WHERE "id" = ${input.cabinetId}::uuid
        AND "is_active" = TRUE
      FOR SHARE
    `;

    const room = rows[0];
    if (!room) throw this.invalidLocation();

    return {
      type: LocationType.ROOM,
      id: room.id,
      label: room.name,
    };
  }

  const rows = await transaction.$queryRaw<
    Array<{ id: string; name: string }>
  >`
    SELECT "id", "name"
    FROM "warehouse"
    WHERE "id" = ${input.warehouseId}::uuid
      AND "is_active" = TRUE
    FOR SHARE
  `;

  const warehouse = rows[0];
  if (!warehouse) throw this.invalidLocation();

  return {
    type: LocationType.WAREHOUSE,
    id: warehouse.id,
    label: warehouse.name,
  };
}

  private invalidLocation(): BadRequestException {
    return new BadRequestException({
      code: 'INVALID_LOCATION',
      message: 'Выбранный активный кабинет или склад не найден.',
    });
  }

  private duplicateInventoryNumber(): ConflictException {
    return new ConflictException({
      code: 'DUPLICATE_INVENTORY_NUMBER',
      message: 'Оборудование с таким инвентарным номером уже зарегистрировано.',
    });
  }
}
