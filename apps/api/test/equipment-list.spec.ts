import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma.service.js';

type EquipmentFixture = {
  id: string;
  inventoryNumber: string;
  name: string;
  type: string;
  status: string;
  technicalState: string;
  roomId: string | null;
  warehouseId: string | null;
  employeeId: string | null;
  repairOrganizationId: string | null;
  registeredAt: Date;
  description: string | null;
  room: { name: string } | null;
  warehouse: { name: string } | null;
  employee: {
    surname: string;
    firstName: string;
    patronymic: string | null;
  } | null;
  repairOrganization: { name: string } | null;
};

const equipmentId = '44444444-4444-4444-8444-444444444444';
const roomId = '11111111-1111-4111-8111-111111111111';
const warehouseId = '22222222-2222-4222-8222-222222222222';
const employeeId = '33333333-3333-4333-8333-333333333333';
const repairOrganizationId = '55555555-5555-4555-8555-555555555555';
const registeredAt = new Date('2026-12-15T10:00:00.000Z');

function createEquipment(
  overrides: Partial<EquipmentFixture> = {},
): EquipmentFixture {
  return {
    id: equipmentId,
    inventoryNumber: 'PC-001',
    name: 'Компьютер',
    type: 'ПК',
    status: 'AVAILABLE',
    technicalState: 'FUNCTIONAL',
    roomId,
    warehouseId: null,
    employeeId: null,
    repairOrganizationId: null,
    registeredAt,
    description: 'Не должно попадать в элемент списка',
    room: { name: 'Кабинет 101' },
    warehouse: null,
    employee: null,
    repairOrganization: null,
    ...overrides,
  };
}

async function createApp(): Promise<INestApplication> {
  vi.spyOn(PrismaService.prototype, 'onModuleInit').mockResolvedValue();
  vi.spyOn(PrismaService.prototype, 'onModuleDestroy').mockResolvedValue();

  const application = await NestFactory.create(AppModule, { logger: false });
  application.setGlobalPrefix('api');
  await application.listen(0, '127.0.0.1');
  return application;
}

function mockEquipmentReads(
  prisma: PrismaService,
  rows: EquipmentFixture[],
  totalItems = rows.length,
) {
  const findMany = vi.fn().mockResolvedValue(rows);
  const count = vi.fn().mockResolvedValue(totalItems);
  const equipmentMutations = {
    create: vi.fn(),
    createMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
    upsert: vi.fn(),
  };
  const operationMutations = {
    create: vi.fn(),
    createMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
    upsert: vi.fn(),
  };

  Object.defineProperty(prisma, 'equipment', {
    configurable: true,
    value: { findMany, count, ...equipmentMutations },
  });
  Object.defineProperty(prisma, 'operation', {
    configurable: true,
    value: operationMutations,
  });

  return {
    findMany,
    count,
    mutations: [
      ...Object.values(equipmentMutations),
      ...Object.values(operationMutations),
    ],
  };
}

describe('equipment list API', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
    vi.restoreAllMocks();
  });

  async function getList(query = '') {
    return fetch(`${await app!.getUrl()}/api/equipment${query}`);
  }

  it('returns a paginated list with only the specified item fields and derived locations', async () => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    mockEquipmentReads(prisma, [
      createEquipment(),
      createEquipment({
        id: '66666666-6666-4666-8666-666666666666',
        inventoryNumber: 'PC-002',
        name: 'Принтер',
        type: 'Принтер',
        status: 'WRITTEN_OFF',
        roomId: null,
        warehouseId,
        room: null,
        warehouse: { name: 'Склад 1' },
      }),
      createEquipment({
        id: '77777777-7777-4777-8777-777777777777',
        inventoryNumber: 'PC-003',
        status: 'ISSUED',
        roomId: null,
        employeeId,
        room: null,
        employee: {
          surname: 'Иванов',
          firstName: 'Иван',
          patronymic: 'Иванович',
        },
      }),
      createEquipment({
        id: '88888888-8888-4888-8888-888888888888',
        inventoryNumber: 'PC-004',
        status: 'IN_REPAIR',
        roomId: null,
        repairOrganizationId,
        room: null,
        repairOrganization: { name: 'Ремонт-Сервис' },
      }),
      createEquipment({
        id: '99999999-9999-4999-8999-999999999999',
        inventoryNumber: 'PC-005',
        status: 'WRITTEN_OFF',
        roomId: null,
        warehouseId: null,
        employeeId: null,
        repairOrganizationId: null,
        room: null,
      }),
    ]);

    const response = await getList();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          inventoryNumber: 'PC-001',
          name: 'Компьютер',
          type: 'ПК',
          status: 'AVAILABLE',
          technicalState: 'FUNCTIONAL',
          currentLocation: 'Кабинет: Кабинет 101',
          registeredAt: registeredAt.toISOString(),
        },
        {
          inventoryNumber: 'PC-002',
          name: 'Принтер',
          type: 'Принтер',
          status: 'WRITTEN_OFF',
          technicalState: 'FUNCTIONAL',
          currentLocation: 'Склад: Склад 1',
          registeredAt: registeredAt.toISOString(),
        },
        {
          inventoryNumber: 'PC-003',
          name: 'Компьютер',
          type: 'ПК',
          status: 'ISSUED',
          technicalState: 'FUNCTIONAL',
          currentLocation: 'Сотрудник: Иванов Иван Иванович',
          registeredAt: registeredAt.toISOString(),
        },
        {
          inventoryNumber: 'PC-004',
          name: 'Компьютер',
          type: 'ПК',
          status: 'IN_REPAIR',
          technicalState: 'FUNCTIONAL',
          currentLocation: 'Ремонтная организация: Ремонт-Сервис',
          registeredAt: registeredAt.toISOString(),
        },
        {
          inventoryNumber: 'PC-005',
          name: 'Компьютер',
          type: 'ПК',
          status: 'WRITTEN_OFF',
          technicalState: 'FUNCTIONAL',
          currentLocation: null,
          registeredAt: registeredAt.toISOString(),
        },
      ],
      page: 1,
      pageSize: 20,
      totalItems: 5,
      totalPages: 1,
    });
  });

  it.each([
    ['инвентарному номеру', 'pc-00'],
    ['наименованию', 'КОМП'],
  ])('searches by a case-insensitive partial match in the %s', async (_field, search) => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const mocks = mockEquipmentReads(prisma, [createEquipment()]);

    const response = await getList(`?search=${encodeURIComponent(search)}`);

    expect(response.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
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
          ],
        }),
      }),
    );
  });

  it('filters by status', async () => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const mocks = mockEquipmentReads(prisma, [
      createEquipment({ status: 'ISSUED' }),
    ]);

    const response = await getList('?status=ISSUED');

    expect(response.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: 'ISSUED' }),
      }),
    );
  });

  it('filters by exact equipment type', async () => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const mocks = mockEquipmentReads(prisma, [
      createEquipment({ type: 'Принтер' }),
    ]);

    const response = await getList('?type=%D0%9F%D1%80%D0%B8%D0%BD%D1%82%D0%B5%D1%80');

    expect(response.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ type: 'Принтер' }),
      }),
    );
  });

  it('combines search, status, and exact type filters', async () => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const search = 'laser';
    const mocks = mockEquipmentReads(prisma, [
      createEquipment({
        inventoryNumber: 'PR-010',
        name: 'Laser printer',
        type: 'Принтер',
        status: 'AVAILABLE',
      }),
    ]);

    const response = await getList(
      `?search=${search}&status=AVAILABLE&type=${encodeURIComponent('Принтер')}`,
    );

    expect(response.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'AVAILABLE',
          type: 'Принтер',
          OR: [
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
          ],
        }),
      }),
    );
  });

  it.each([
    ['registeredAt', 'asc'],
    ['registeredAt', 'desc'],
    ['inventoryNumber', 'asc'],
    ['inventoryNumber', 'desc'],
  ])('sorts by %s %s with a stable id tie-breaker', async (sortBy, sortOrder) => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const mocks = mockEquipmentReads(prisma, [createEquipment()]);

    const response = await getList(`?sortBy=${sortBy}&sortOrder=${sortOrder}`);

    expect(response.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
      }),
    );
  });

  it('defaults to registeredAt descending and page 1 with pageSize 20', async () => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const mocks = mockEquipmentReads(prisma, [createEquipment()]);

    const response = await getList();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      page: 1,
      pageSize: 20,
      totalItems: 1,
      totalPages: 1,
    });
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 0,
        take: 20,
        orderBy: [{ registeredAt: 'desc' }, { id: 'asc' }],
      }),
    );
  });

  it.each([1, 100])('accepts pageSize boundary %s', async (pageSize) => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const mocks = mockEquipmentReads(prisma, [createEquipment()]);

    const response = await getList(`?page=1&pageSize=${pageSize}`);

    expect(response.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 0, take: pageSize }),
    );
  });

  it('returns an empty list with default pagination metadata', async () => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    mockEquipmentReads(prisma, []);

    const response = await getList();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [],
      page: 1,
      pageSize: 20,
      totalItems: 0,
      totalPages: 0,
    });
  });

  it('returns an empty page beyond the result range with pagination metadata', async () => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const mocks = mockEquipmentReads(prisma, [], 5);

    const response = await getList('?page=4&pageSize=2');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [],
      page: 4,
      pageSize: 2,
      totalItems: 5,
      totalPages: 3,
    });
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 6, take: 2 }),
    );
  });

  it.each([
    ['page zero', '?page=0'],
    ['fractional page', '?page=1.5'],
    ['page size zero', '?pageSize=0'],
    ['page size above the maximum', '?pageSize=101'],
    ['unknown status', '?status=UNKNOWN'],
    ['unsupported sort field', '?sortBy=name'],
    ['unsupported sort direction', '?sortOrder=sideways'],
  ])('rejects invalid query parameters: %s', async (_case, query) => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const mocks = mockEquipmentReads(prisma, []);

    const response = await getList(query);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: expect.any(String),
      message: expect.any(String),
    });
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.count).not.toHaveBeenCalled();
  });

  it.each([
    new Prisma.PrismaClientInitializationError(
      'Database unavailable',
      '7.10.1',
    ),
    new Prisma.PrismaClientKnownRequestError('Database unavailable', {
      code: 'P1001',
      clientVersion: '7.10.1',
    }),
  ])('returns HTTP 503 when the database is unavailable', async (error) => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const mocks = mockEquipmentReads(prisma, []);
    mocks.findMany.mockRejectedValue(error);

    const response = await getList();

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: 'DATABASE_UNAVAILABLE',
      message: 'База данных временно недоступна. Повторите попытку позже.',
    });
  });

  it('does not mutate equipment or operation history while reading the list', async () => {
    app = await createApp();
    const prisma = app.get(PrismaService);
    const mocks = mockEquipmentReads(prisma, [createEquipment()]);

    const response = await getList();

    expect(response.status).toBe(200);
    for (const mutation of mocks.mutations) {
      expect(mutation).not.toHaveBeenCalled();
    }
  });
});
