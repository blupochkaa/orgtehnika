import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma.service.js';
import { listenAsAdministrator } from './authenticated-fixture.js';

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

type EquipmentOperationFixture = {
  id: string;
  type: string;
  occurredAt: Date;
  actorUserId: string;
  fromLocationType: string | null;
  fromLocationId: string | null;
  fromLocationLabel: string | null;
  toLocationType: string | null;
  toLocationId: string | null;
  toLocationLabel: string | null;
  statusBefore: string | null;
  statusAfter: string | null;
  technicalStateBefore: string | null;
  technicalStateAfter: string | null;
  nameBefore: string | null;
  nameAfter: string | null;
  typeBefore: string | null;
  typeAfter: string | null;
  descriptionBefore: string | null;
  descriptionAfter: string | null;
  reason: string | null;
  comment: string | null;
  plannedReturnAt: Date | null;
  repairResult: string | null;
  writeoffDecisionId: string | null;
};

type WriteoffDecisionFixture = {
  id: string;
  reason: string;
  decidedAt: Date;
  approvedByUserId: string;
};

type EquipmentDetailsFixture = EquipmentFixture & {
  operations: EquipmentOperationFixture[];
  writeoffDecision: WriteoffDecisionFixture | null;
};

const equipmentId = '44444444-4444-4444-8444-444444444444';
const roomId = '11111111-1111-4111-8111-111111111111';
const warehouseId = '22222222-2222-4222-8222-222222222222';
const employeeId = '33333333-3333-4333-8333-333333333333';
const repairOrganizationId = '55555555-5555-4555-8555-555555555555';
const detailsActorUserId = '66666666-6666-4666-8666-666666666666';
const registeredAt = new Date('2026-12-15T10:00:00.000Z');
let sessionHeaders: Record<string, string> = {};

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

function createEquipmentOperation(
  overrides: Partial<EquipmentOperationFixture> = {},
): EquipmentOperationFixture {
  return {
    id: '77777777-7777-4777-8777-777777777777',
    type: 'REGISTRATION',
    occurredAt: registeredAt,
    actorUserId: detailsActorUserId,
    fromLocationType: null,
    fromLocationId: null,
    fromLocationLabel: null,
    toLocationType: 'ROOM',
    toLocationId: roomId,
    toLocationLabel: 'Кабинет 101',
    statusBefore: null,
    statusAfter: 'AVAILABLE',
    technicalStateBefore: null,
    technicalStateAfter: 'FUNCTIONAL',
    nameBefore: null,
    nameAfter: null,
    typeBefore: null,
    typeAfter: null,
    descriptionBefore: null,
    descriptionAfter: null,
    reason: null,
    comment: null,
    plannedReturnAt: null,
    repairResult: null,
    writeoffDecisionId: null,
    ...overrides,
  };
}

function createEquipmentDetails(
  overrides: Partial<EquipmentDetailsFixture> = {},
): EquipmentDetailsFixture {
  return {
    ...createEquipment(),
    operations: [],
    writeoffDecision: null,
    ...overrides,
  };
}

async function createApp(): Promise<INestApplication> {
  vi.spyOn(PrismaService.prototype, 'onModuleInit').mockResolvedValue();
  vi.spyOn(PrismaService.prototype, 'onModuleDestroy').mockResolvedValue();

  const application = await NestFactory.create(AppModule, { logger: false });
  application.setGlobalPrefix('api');
  sessionHeaders = await listenAsAdministrator(application, detailsActorUserId);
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

function mockEquipmentDetailsReads(
  prisma: PrismaService,
  equipment: EquipmentDetailsFixture | null,
) {
  const findUnique = vi.fn().mockResolvedValue(equipment);
  const findFirst = vi.fn().mockResolvedValue(equipment);
  const findMany = vi.fn().mockResolvedValue(equipment ? [equipment] : []);
  const operationFindMany = vi
    .fn()
    .mockResolvedValue(equipment?.operations ?? []);
  const writeoffDecisionFindUnique = vi
    .fn()
    .mockResolvedValue(equipment?.writeoffDecision ?? null);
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
  const writeoffDecisionMutations = {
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
    value: {
      findUnique,
      findFirst,
      findMany,
      ...equipmentMutations,
    },
  });
  Object.defineProperty(prisma, 'operation', {
    configurable: true,
    value: {
      findMany: operationFindMany,
      ...operationMutations,
    },
  });
  Object.defineProperty(prisma, 'writeoffDecision', {
    configurable: true,
    value: {
      findUnique: writeoffDecisionFindUnique,
      ...writeoffDecisionMutations,
    },
  });

  return {
    reads: [
      findUnique,
      findFirst,
      findMany,
      operationFindMany,
      writeoffDecisionFindUnique,
    ],
    equipmentReads: { findUnique, findFirst, findMany },
    mutations: [
      ...Object.values(equipmentMutations),
      ...Object.values(operationMutations),
      ...Object.values(writeoffDecisionMutations),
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
    return fetch(`${await app!.getUrl()}/api/equipment${query}`, { headers: sessionHeaders });
  }

  it('returns the equipment UUID needed to open its details', async () => {
    app = await createApp();
    mockEquipmentReads(app.get(PrismaService), [createEquipment()]);

    const response = await getList();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [{ id: equipmentId, inventoryNumber: 'PC-001' }],
    });
  });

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
          id: equipmentId,
          inventoryNumber: 'PC-001',
          name: 'Компьютер',
          type: 'ПК',
          status: 'AVAILABLE',
          technicalState: 'FUNCTIONAL',
          currentLocation: 'Кабинет: Кабинет 101',
          registeredAt: registeredAt.toISOString(),
        },
        {
          id: '66666666-6666-4666-8666-666666666666',
          inventoryNumber: 'PC-002',
          name: 'Принтер',
          type: 'Принтер',
          status: 'WRITTEN_OFF',
          technicalState: 'FUNCTIONAL',
          currentLocation: 'Склад: Склад 1',
          registeredAt: registeredAt.toISOString(),
        },
        {
          id: '77777777-7777-4777-8777-777777777777',
          inventoryNumber: 'PC-003',
          name: 'Компьютер',
          type: 'ПК',
          status: 'ISSUED',
          technicalState: 'FUNCTIONAL',
          currentLocation: 'Сотрудник: Иванов Иван Иванович',
          registeredAt: registeredAt.toISOString(),
        },
        {
          id: '88888888-8888-4888-8888-888888888888',
          inventoryNumber: 'PC-004',
          name: 'Компьютер',
          type: 'ПК',
          status: 'IN_REPAIR',
          technicalState: 'FUNCTIONAL',
          currentLocation: 'Ремонтная организация: Ремонт-Сервис',
          registeredAt: registeredAt.toISOString(),
        },
        {
          id: '99999999-9999-4999-8999-999999999999',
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

  describe('equipment details API', () => {
    async function getDetails(id = equipmentId) {
      return fetch(`${await app!.getUrl()}/api/equipment/${id}`, { headers: sessionHeaders });
    }

    function operationResponse(operation: EquipmentOperationFixture) {
      return {
        ...operation,
        occurredAt: operation.occurredAt.toISOString(),
        plannedReturnAt: operation.plannedReturnAt?.toISOString() ?? null,
      };
    }

    it('returns the equipment card with its existing model fields and operation data', async () => {
      app = await createApp();
      const equipment = createEquipmentDetails({
        operations: [
          createEquipmentOperation({
            fromLocationType: 'WAREHOUSE',
            fromLocationId: warehouseId,
            fromLocationLabel: 'Склад 1',
            toLocationLabel: 'Кабинет 101',
          }),
        ],
      });
      mockEquipmentDetailsReads(app.get(PrismaService), equipment);

      const response = await getDetails();
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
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
        registeredAt: registeredAt.toISOString(),
        description: 'Не должно попадать в элемент списка',
        currentLocation: 'Кабинет: Кабинет 101',
        writeoffDecision: null,
      });
      expect(body.operations).toEqual(
        equipment.operations.map(operationResponse),
      );
      expect(body.operations[0]).toMatchObject({
        actorUserId: detailsActorUserId,
      });
      expect(body.operations[0]).not.toHaveProperty('user');
      expect(body.operations[0]).not.toHaveProperty('actorUser');
      expect(body.operations[0]).not.toHaveProperty('username');
      expect(body.operations[0]).not.toHaveProperty('passwordHash');
    });

    it('returns nullable equipment fields and empty related data', async () => {
      app = await createApp();
      const equipment = createEquipmentDetails({
        status: 'WRITTEN_OFF',
        roomId: null,
        warehouseId: null,
        employeeId: null,
        repairOrganizationId: null,
        description: null,
        room: null,
      });
      mockEquipmentDetailsReads(app.get(PrismaService), equipment);

      const response = await getDetails();
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        roomId: null,
        warehouseId: null,
        employeeId: null,
        repairOrganizationId: null,
        description: null,
        currentLocation: null,
        operations: [],
        writeoffDecision: null,
      });
    });

    const locationCases: Array<{
      label: string;
      overrides: Partial<EquipmentDetailsFixture>;
      expectedLocation: string;
    }> = [
      {
        label: 'room',
        overrides: {
          roomId,
          room: { name: 'Кабинет 101' },
          warehouseId: null,
          warehouse: null,
          employeeId: null,
          employee: null,
          repairOrganizationId: null,
          repairOrganization: null,
        },
        expectedLocation: 'Кабинет: Кабинет 101',
      },
      {
        label: 'warehouse',
        overrides: {
          roomId: null,
          room: null,
          warehouseId,
          warehouse: { name: 'Склад 1' },
          employeeId: null,
          employee: null,
          repairOrganizationId: null,
          repairOrganization: null,
        },
        expectedLocation: 'Склад: Склад 1',
      },
      {
        label: 'employee',
        overrides: {
          status: 'ISSUED',
          roomId: null,
          room: null,
          warehouseId: null,
          warehouse: null,
          employeeId,
          employee: {
            surname: 'Иванов',
            firstName: 'Иван',
            patronymic: 'Иванович',
          },
          repairOrganizationId: null,
          repairOrganization: null,
        },
        expectedLocation: 'Сотрудник: Иванов Иван Иванович',
      },
      {
        label: 'employee without patronymic',
        overrides: {
          status: 'ISSUED',
          roomId: null,
          room: null,
          warehouseId: null,
          warehouse: null,
          employeeId,
          employee: {
            surname: 'Иванов',
            firstName: 'Иван',
            patronymic: null,
          },
          repairOrganizationId: null,
          repairOrganization: null,
        },
        expectedLocation: 'Сотрудник: Иванов Иван',
      },
      {
        label: 'repair organization',
        overrides: {
          status: 'IN_REPAIR',
          roomId: null,
          room: null,
          warehouseId: null,
          warehouse: null,
          employeeId: null,
          employee: null,
          repairOrganizationId,
          repairOrganization: { name: 'Ремонт-Сервис' },
        },
        expectedLocation: 'Ремонтная организация: Ремонт-Сервис',
      },
    ];

    it.each(locationCases)(
      'returns currentLocation for $label',
      async ({ overrides, expectedLocation }) => {
        app = await createApp();
        mockEquipmentDetailsReads(
          app.get(PrismaService),
          createEquipmentDetails(overrides),
        );

        const response = await getDetails();

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          currentLocation: expectedLocation,
        });
      },
    );

    it('returns null currentLocation for written-off equipment but preserves historical snapshots', async () => {
      app = await createApp();
      const operation = createEquipmentOperation({
        type: 'WRITEOFF',
        fromLocationType: 'ROOM',
        fromLocationId: roomId,
        fromLocationLabel: 'Кабинет 101 на момент списания',
        toLocationType: null,
        toLocationId: null,
        toLocationLabel: null,
        statusAfter: 'WRITTEN_OFF',
      });
      const equipment = createEquipmentDetails({
        status: 'WRITTEN_OFF',
        roomId: null,
        warehouseId: null,
        employeeId: null,
        repairOrganizationId: null,
        room: null,
        operations: [operation],
      });
      mockEquipmentDetailsReads(app.get(PrismaService), equipment);

      const response = await getDetails();
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.currentLocation).toBeNull();
      expect(body.operations).toMatchObject([
        {
          fromLocationId: roomId,
          fromLocationLabel: 'Кабинет 101 на момент списания',
          toLocationId: null,
          toLocationLabel: null,
        },
      ]);
    });

    it('returns all operations sorted by occurredAt descending and id ascending', async () => {
      app = await createApp();
      const olderOperation = createEquipmentOperation({
        id: '99999999-9999-4999-8999-999999999999',
        occurredAt: new Date('2026-12-13T10:00:00.000Z'),
      });
      const tiedOperationB = createEquipmentOperation({
        id: '88888888-8888-4888-8888-888888888888',
        occurredAt: new Date('2026-12-14T10:00:00.000Z'),
      });
      const tiedOperationA = createEquipmentOperation({
        id: '77777777-7777-4777-8777-777777777778',
        occurredAt: new Date('2026-12-14T10:00:00.000Z'),
      });
      const prismaOrderedOperations = [
        tiedOperationA,
        tiedOperationB,
        olderOperation,
      ];
      const mocks = mockEquipmentDetailsReads(
        app.get(PrismaService),
        createEquipmentDetails({
          operations: prismaOrderedOperations,
        }),
      );

      const response = await getDetails();
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.operations.map((operation: { id: string }) => operation.id)).toEqual([
        tiedOperationA.id,
        tiedOperationB.id,
        olderOperation.id,
      ]);
      expect(mocks.equipmentReads.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            operations: expect.objectContaining({
              orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }],
            }),
          }),
        }),
      );
    });

    it('returns a writeoff decision with existing fields and no user names', async () => {
      app = await createApp();
      const decision: WriteoffDecisionFixture = {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        reason: 'Не подлежит ремонту',
        decidedAt: new Date('2026-12-15T11:00:00.000Z'),
        approvedByUserId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      };
      mockEquipmentDetailsReads(
        app.get(PrismaService),
        createEquipmentDetails({ writeoffDecision: decision }),
      );

      const response = await getDetails();
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.writeoffDecision).toEqual({
        id: decision.id,
        reason: decision.reason,
        decidedAt: decision.decidedAt.toISOString(),
        approvedByUserId: decision.approvedByUserId,
      });
      expect(body.writeoffDecision).not.toHaveProperty('approvedBy');
    });

    it('rejects an invalid UUID with HTTP 400 before reading equipment', async () => {
      app = await createApp();
      const mocks = mockEquipmentDetailsReads(
        app.get(PrismaService),
        createEquipmentDetails(),
      );

      const response = await getDetails('not-a-uuid');

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: expect.any(String),
      });
      for (const read of mocks.reads) {
        expect(read).not.toHaveBeenCalled();
      }
    });

    it('returns HTTP 404 when a valid UUID does not identify equipment', async () => {
      app = await createApp();
      mockEquipmentDetailsReads(app.get(PrismaService), null);

      const response = await getDetails();

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        code: 'EQUIPMENT_NOT_FOUND',
        message: expect.any(String),
      });
    });

    it.each([
      new Prisma.PrismaClientInitializationError(
        'Database unavailable',
        '7.10.1',
      ),
      ...['P1001', 'P1002', 'P1017'].map(
        (code) =>
          new Prisma.PrismaClientKnownRequestError('Database unavailable', {
            code,
            clientVersion: '7.10.1',
          }),
      ),
    ])('returns HTTP 503 when the database is unavailable', async (error) => {
      app = await createApp();
      const mocks = mockEquipmentDetailsReads(
        app.get(PrismaService),
        createEquipmentDetails(),
      );
      for (const read of mocks.reads) {
        read.mockRejectedValue(error);
      }

      const response = await getDetails();

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        code: 'DATABASE_UNAVAILABLE',
        message: 'База данных временно недоступна. Повторите попытку позже.',
      });
    });

    it('does not mutate equipment, operation history, or writeoff decisions while reading', async () => {
      app = await createApp();
      const mocks = mockEquipmentDetailsReads(
        app.get(PrismaService),
        createEquipmentDetails({
          operations: [createEquipmentOperation()],
        }),
      );

      const response = await getDetails();

      expect(response.status).toBe(200);
      for (const mutation of mocks.mutations) {
        expect(mutation).not.toHaveBeenCalled();
      }
    });
  });
});
