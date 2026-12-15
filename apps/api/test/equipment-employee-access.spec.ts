import { randomUUID } from 'node:crypto';
import { EquipmentStatus, LocationType, OperationType, TechnicalState } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EquipmentListService } from '../src/equipment-list.service.js';
import { EquipmentDetailsService } from '../src/equipment-details.service.js';
import { PrismaService } from '../src/prisma.service.js';

describe('employee equipment visibility', () => {
  const employeeId = randomUUID();
  const equipmentId = randomUUID();
  let prisma: PrismaService;
  let findMany: ReturnType<typeof vi.fn>;
  let count: ReturnType<typeof vi.fn>;
  let findFirst: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', 'postgresql://127.0.0.1/auth_test');
    prisma = new PrismaService();
    findMany = vi.fn().mockResolvedValue([]);
    count = vi.fn().mockResolvedValue(0);
    findFirst = vi.fn().mockResolvedValue(null);
    Object.defineProperty(prisma, 'equipment', {
      value: { findMany, count, findFirst }, configurable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('filters both the page and its totals by the employee before pagination', async () => {
    const service = new EquipmentListService(prisma);
    await expect(service.listForEmployee({
      search: 'PC', status: 'ISSUED', type: 'ПК', page: '2', pageSize: '5',
    }, employeeId)).resolves.toMatchObject({
      items: [], page: 2, pageSize: 5, totalItems: 0, totalPages: 0,
    });
    const pageQuery = findMany.mock.calls[0][0];
    const countQuery = count.mock.calls[0][0];
    expect(pageQuery.where).toMatchObject({
      employeeId,
      status: EquipmentStatus.ISSUED,
      type: 'ПК',
      OR: expect.any(Array),
    });
    expect(countQuery.where).toEqual(pageQuery.where);
    expect(pageQuery.skip).toBe(5);
    expect(pageQuery.take).toBe(5);
  });

  it('does not broaden visibility when the employee requests a different status', async () => {
    const service = new EquipmentListService(prisma);
    await service.listForEmployee({ status: 'AVAILABLE' }, employeeId);
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      employeeId,
      status: EquipmentStatus.ISSUED,
      AND: expect.arrayContaining([{ status: EquipmentStatus.AVAILABLE }]),
    });
    expect(count.mock.calls[0][0].where).toEqual(findMany.mock.calls[0][0].where);
  });

  it('includes the UUID of equipment visible to the employee', async () => {
    findMany.mockResolvedValue([{
      id: equipmentId, inventoryNumber: 'PC-1', name: 'ПК', type: 'ПК',
      status: EquipmentStatus.ISSUED, technicalState: TechnicalState.FUNCTIONAL,
      registeredAt: new Date('2026-01-01T00:00:00Z'),
      room: null, warehouse: null, repairOrganization: null,
      employee: { surname: 'Иванов', firstName: 'Иван', patronymic: null },
    }]);
    count.mockResolvedValue(1);
    const result = await new EquipmentListService(prisma).listForEmployee({}, employeeId);
    expect(result.items).toMatchObject([{ id: equipmentId, inventoryNumber: 'PC-1' }]);
    expect(findMany.mock.calls[0][0].where).toMatchObject({ employeeId, status: EquipmentStatus.ISSUED });
  });

  it('returns only allowed fields and own issue/return operations', async () => {
    const date = new Date('2026-01-01T00:00:00Z');
    findFirst.mockResolvedValue({
      id: equipmentId,
      inventoryNumber: 'PC-1',
      name: 'ПК',
      type: 'ПК',
      status: EquipmentStatus.ISSUED,
      technicalState: TechnicalState.FUNCTIONAL,
      registeredAt: date,
      employee: { surname: 'Иванов', firstName: 'Иван', patronymic: null },
      description: 'private equipment note',
      operations: [{
        id: randomUUID(), type: OperationType.RETURN, occurredAt: date,
        plannedReturnAt: date, comment: 'private operation note', actorUserId: randomUUID(),
      }],
    });
    const service = new EquipmentDetailsService(prisma);
    const result = await service.getForEmployee(equipmentId, employeeId);
    expect(result).toMatchObject({
      id: equipmentId,
      currentLocation: 'Сотрудник: Иванов Иван',
      operations: [{ type: OperationType.RETURN, plannedReturnAt: null }],
    });
    expect(JSON.stringify(result)).not.toContain('private');
    const query = findFirst.mock.calls[0][0];
    expect(query.where).toMatchObject({
      id: equipmentId, employeeId, status: EquipmentStatus.ISSUED,
    });
    expect(query.select.operations.where.OR).toEqual([
      { type: OperationType.ISSUE, toLocationType: LocationType.EMPLOYEE, toLocationId: employeeId },
      { type: OperationType.RETURN, fromLocationType: LocationType.EMPLOYEE, fromLocationId: employeeId },
    ]);
  });

  it('returns the same 404 for absent and inaccessible equipment', async () => {
    const service = new EquipmentDetailsService(prisma);
    await expect(service.getForEmployee(equipmentId, employeeId)).rejects.toMatchObject({
      status: 404,
      response: expect.objectContaining({ code: 'EQUIPMENT_NOT_FOUND' }),
    });
  });
});
