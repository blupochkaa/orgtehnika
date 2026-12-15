import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma.service.js';
import { listenAsAdministrator } from './authenticated-fixture.js';

const validInput: Record<string, unknown> = {
  inventoryNumber: 'PC-001',
  name: 'Компьютер',
  type: 'ПК',
  cabinetId: '11111111-1111-4111-8111-111111111111',
};

const actorId = '33333333-3333-4333-8333-333333333333';
const equipmentId = '44444444-4444-4444-8444-444444444444';
let sessionHeaders: Record<string, string> = {};

function createTransactionClient() {
  const registeredAt = new Date('2026-12-15T10:00:00.000Z');

  return {
    $queryRaw: vi.fn(
      (query: TemplateStringsArray, ...values: unknown[]) => {
        const isRoom = query.join(' ').includes('"room"');

        return Promise.resolve([
          {
            id: values[0],
            name: isRoom ? 'Кабинет 101' : 'Склад 1',
          },
        ]);
      },
    ),
    room: {
      findFirst: vi.fn(),
    },
    warehouse: {
      findFirst: vi.fn(),
    },
    equipment: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({
        id: equipmentId,
        inventoryNumber: 'pc-001',
        name: 'Компьютер',
        type: 'ПК',
        status: 'AVAILABLE',
        technicalState: 'FUNCTIONAL',
        roomId: validInput.cabinetId,
        warehouseId: null,
        employeeId: null,
        repairOrganizationId: null,
        registeredAt,
        description: null,
      }),
    },
    operation: {
      create: vi.fn().mockResolvedValue({ id: '55555555-5555-4555-8555-555555555555' }),
    },
  };
}

async function createApp(sessionUserId?: string): Promise<INestApplication> {
  vi.spyOn(PrismaService.prototype, 'onModuleInit').mockResolvedValue();
  vi.spyOn(PrismaService.prototype, 'onModuleDestroy').mockResolvedValue();

  const application = await NestFactory.create(AppModule, { logger: false });
  application.setGlobalPrefix('api');
  sessionHeaders = {};
  if (sessionUserId) {
    sessionHeaders = await listenAsAdministrator(application, sessionUserId);
  } else {
    await application.listen(0, '127.0.0.1');
  }
  return application;
}

function mockTransaction(
  prisma: PrismaService,
  transactionClient: ReturnType<typeof createTransactionClient>,
) {
  const runTransaction = vi.fn(
    async (callback: (client: Prisma.TransactionClient) => Promise<unknown>) =>
      callback(transactionClient as unknown as Prisma.TransactionClient),
  );
  Object.defineProperty(prisma, '$transaction', {
    configurable: true,
    value: runTransaction,
  });
  return runTransaction;
}

describe('equipment registration API', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
    vi.restoreAllMocks();
  });

  it('rejects requests without an authenticated user session', async () => {
    app = await createApp();

    const response = await fetch(`${await app.getUrl()}/api/equipment`, {
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(validInput),
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      code: 'UNAUTHENTICATED',
      message: expect.any(String),
    });
  });

  it('creates equipment and its registration operation in one transaction', async () => {
    app = await createApp(actorId);
    const prisma = app.get(PrismaService);
    const transactionClient = createTransactionClient();
    const runTransaction = mockTransaction(prisma, transactionClient);

    const response = await fetch(`${await app.getUrl()}/api/equipment`, {
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...validInput,
        inventoryNumber: '  pc-001  ',
        description: 'Офисный компьютер',
      }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      id: equipmentId,
      inventoryNumber: 'pc-001',
      status: 'AVAILABLE',
      technicalState: 'FUNCTIONAL',
    });
    expect(runTransaction).toHaveBeenCalledOnce();
    expect(transactionClient.$queryRaw).toHaveBeenCalledOnce();
    expect(transactionClient.equipment.findFirst).toHaveBeenCalledWith({
      where: {
        inventoryNumber: { equals: 'pc-001', mode: 'insensitive' },
      },
      select: { id: true },
    });
    expect(transactionClient.equipment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        inventoryNumber: 'pc-001',
        status: 'AVAILABLE',
        technicalState: 'FUNCTIONAL',
        roomId: validInput.cabinetId,
        warehouseId: null,
        description: 'Офисный компьютер',
      }),
    });
    expect(transactionClient.operation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        equipmentId,
        actorUserId: actorId,
        type: 'REGISTRATION',
        statusAfter: 'AVAILABLE',
        technicalStateAfter: 'FUNCTIONAL',
        toLocationType: 'ROOM',
        toLocationId: validInput.cabinetId,
        toLocationLabel: 'Кабинет 101',
      }),
    });
  });

  it('registers equipment in an active warehouse', async () => {
    const warehouseId = '22222222-2222-4222-8222-222222222222';
    app = await createApp(actorId);
    const prisma = app.get(PrismaService);
    const transactionClient = createTransactionClient();
    transactionClient.warehouse.findFirst.mockResolvedValue({
      id: warehouseId,
      name: 'Склад 1',
    });
    mockTransaction(prisma, transactionClient);

    const response = await fetch(`${await app.getUrl()}/api/equipment`, {
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        inventoryNumber: 'PR-002',
        name: 'Принтер',
        type: 'Принтер',
        warehouseId,
      }),
    });

    expect(response.status).toBe(201);
    expect(transactionClient.$queryRaw).toHaveBeenCalledOnce();
    expect(transactionClient.equipment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        warehouseId,
        roomId: null,
      }),
    });
    expect(transactionClient.operation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        toLocationType: 'WAREHOUSE',
        toLocationId: warehouseId,
        toLocationLabel: 'Склад 1',
      }),
    });
  });

  it('rejects client-supplied server fields before opening a transaction', async () => {
    app = await createApp(actorId);
    const prisma = app.get(PrismaService);
    const transactionClient = createTransactionClient();
    const runTransaction = mockTransaction(prisma, transactionClient);

    const response = await fetch(`${await app.getUrl()}/api/equipment`, {
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ ...validInput, status: 'ISSUED' }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.any(String),
    });
    expect(runTransaction).not.toHaveBeenCalled();
  });

  it('rejects client-supplied actorUserId before opening a transaction', async () => {
    app = await createApp(actorId);
    const prisma = app.get(PrismaService);
    const transactionClient = createTransactionClient();
    const runTransaction = mockTransaction(prisma, transactionClient);

    const response = await fetch(`${await app.getUrl()}/api/equipment`, {
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ ...validInput, actorUserId: actorId }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.any(String),
    });
    expect(runTransaction).not.toHaveBeenCalled();
  });

  it('rejects an inactive initial location without creating records', async () => {
    app = await createApp(actorId);
    const prisma = app.get(PrismaService);
    const transactionClient = createTransactionClient();
    transactionClient.$queryRaw.mockResolvedValueOnce([]);
    mockTransaction(prisma, transactionClient);

    const response = await fetch(`${await app.getUrl()}/api/equipment`, {
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(validInput),
    });

    expect(response.status).toBe(400);
    expect(transactionClient.equipment.create).not.toHaveBeenCalled();
    expect(transactionClient.operation.create).not.toHaveBeenCalled();
  });

  it('rejects a case-insensitive duplicate inventory number', async () => {
    app = await createApp(actorId);
    const prisma = app.get(PrismaService);
    const transactionClient = createTransactionClient();
    transactionClient.equipment.findFirst.mockResolvedValue({ id: equipmentId });
    mockTransaction(prisma, transactionClient);

    const response = await fetch(`${await app.getUrl()}/api/equipment`, {
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(validInput),
    });

    expect(response.status).toBe(409);
    expect(transactionClient.equipment.create).not.toHaveBeenCalled();
    expect(transactionClient.operation.create).not.toHaveBeenCalled();
  });

  it('maps a concurrent database uniqueness conflict to HTTP 409', async () => {
    app = await createApp(actorId);
    const prisma = app.get(PrismaService);
    const transactionClient = createTransactionClient();
    transactionClient.equipment.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '7.10.1',
      }),
    );
    mockTransaction(prisma, transactionClient);

    const response = await fetch(`${await app.getUrl()}/api/equipment`, {
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(validInput),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'DUPLICATE_INVENTORY_NUMBER',
      message: expect.any(String),
    });
    expect(transactionClient.operation.create).not.toHaveBeenCalled();
  });

  it('maps a database initialization error to HTTP 503', async () => {
    app = await createApp(actorId);
    const prisma = app.get(PrismaService);
    const runTransaction = mockTransaction(prisma, createTransactionClient());
    runTransaction.mockRejectedValue(
      new Prisma.PrismaClientInitializationError(
        'Database unavailable',
        '7.10.1',
      ),
    );

    const response = await fetch(`${await app.getUrl()}/api/equipment`, {
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(validInput),
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: 'DATABASE_UNAVAILABLE',
      message: 'База данных временно недоступна. Повторите попытку позже.',
    });
  });

  it('maps a P1001 database connection error to HTTP 503', async () => {
    app = await createApp(actorId);
    const prisma = app.get(PrismaService);
    const runTransaction = mockTransaction(prisma, createTransactionClient());
    runTransaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Database unavailable', {
        code: 'P1001',
        clientVersion: '7.10.1',
      }),
    );

    const response = await fetch(`${await app.getUrl()}/api/equipment`, {
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      body: JSON.stringify(validInput),
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: 'DATABASE_UNAVAILABLE',
      message: 'База данных временно недоступна. Повторите попытку позже.',
    });
  });
});
