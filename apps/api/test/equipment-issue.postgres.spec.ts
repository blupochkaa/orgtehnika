import { randomUUID } from 'node:crypto';
import { ConflictException, BadRequestException } from '@nestjs/common';
import { EquipmentStatus, EmployeeWorkStatus, OperationType, Prisma, TechnicalState } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EquipmentIssueService } from '../src/equipment-issue.controller.js';
import { PrismaService } from '../src/prisma.service.js';

const databaseUrl = process.env.EQUIPMENT_ISSUE_TEST_DATABASE_URL;
const runDatabaseTests = databaseUrl ? describe : describe.skip;

runDatabaseTests('equipment issue on isolated PostgreSQL', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const clients: PrismaService[] = [];
  let monitor: PrismaService;
  let first: PrismaService;
  let second: PrismaService;
  let blocker: PrismaService;
  let userId: string;
  let roomId: string;

  function client(name: string): PrismaService {
    if (!databaseUrl) throw new Error('Isolated test database URL is required');
    const url = new URL(databaseUrl);
    if (url.hostname !== '127.0.0.1' || url.username !== 'app_runtime'
        || !/^\/issue_test_[a-f0-9]{32}$/.test(url.pathname)) {
      throw new Error('Equipment issue tests require a dedicated local issue_test database');
    }
    url.searchParams.set('application_name', `issue_${suffix}_${name}`);
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = url.toString();
    try {
      const prisma = new PrismaService();
      clients.push(prisma);
      return prisma;
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  }

  async function waitForLock(name: string): Promise<void> {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const rows = await monitor.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*) AS count FROM pg_stat_activity
        WHERE application_name = ${`issue_${suffix}_${name}`}
          AND wait_event_type = 'Lock'
      `;
      if (rows[0].count > 0n) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Timed out waiting for PostgreSQL lock: ${name}`);
  }

  async function fixture() {
    const employee = await monitor.employee.create({
      data: { surname: 'Тестов', firstName: 'Тест', workStatus: EmployeeWorkStatus.WORKING },
    });
    const equipment = await monitor.equipment.create({
      data: {
        inventoryNumber: randomUUID(), name: 'Тест', type: 'Тест',
        status: EquipmentStatus.AVAILABLE, technicalState: TechnicalState.FUNCTIONAL,
        roomId, registeredAt: new Date(),
      },
    });
    return { employee, equipment };
  }

  function input(employeeId: string, time = Date.now() + 60_000) {
    return { employeeId, plannedReturnAt: new Date(time).toISOString(), requestId: randomUUID() };
  }

  async function holdLock(sql: 'employee' | 'equipment', id: string) {
    let unlock!: () => void;
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const release = new Promise<void>((resolve) => { unlock = resolve; });
    const transaction = blocker.$transaction(async (tx) => {
      if (sql === 'employee') {
        await tx.$queryRaw`SELECT id FROM employee WHERE id = ${id}::uuid FOR UPDATE`;
      } else {
        await tx.$queryRaw`SELECT id FROM equipment WHERE id = ${id}::uuid FOR UPDATE`;
      }
      locked();
      await release;
    }, { timeout: 10_000 });
    await Promise.race([ready, transaction]);
    return { unlock, transaction };
  }

  beforeAll(async () => {
    monitor = client('monitor');
    first = client('first');
    second = client('second');
    blocker = client('blocker');
    await Promise.all(clients.map((prisma) => prisma.$connect()));
    const user = await monitor.user.create({
      data: { username: `issue_${suffix}`, passwordHash: 'test-only', isBlocked: false },
    });
    userId = user.id;
    roomId = (await monitor.room.create({ data: { name: `issue_${suffix}` } })).id;
  });

  afterAll(async () => {
    await Promise.all(clients.map((prisma) => prisma.$disconnect()));
  });

  it('commits only one of two simultaneous issues to different employees', async () => {
    const { employee, equipment } = await fixture();
    const other = await monitor.employee.create({
      data: { surname: 'Другой', firstName: 'Тест', workStatus: EmployeeWorkStatus.WORKING },
    });

    const lock = await holdLock('equipment', equipment.id);
    const results = Promise.allSettled([
      new EquipmentIssueService(first).issue(equipment.id, input(employee.id), userId),
      new EquipmentIssueService(second).issue(equipment.id, input(other.id), userId),
    ]);
    try {
      await Promise.all([waitForLock('first'), waitForLock('second')]);
    } finally {
      lock.unlock();
      await lock.transaction;
    }
    const outcomes = await results;
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find((result) => result.status === 'rejected');
    expect(rejected).toMatchObject({ status: 'rejected', reason: expect.any(ConflictException) });
    const operations = await monitor.operation.findMany({ where: { equipmentId: equipment.id, type: OperationType.ISSUE } });
    const saved = await monitor.equipment.findUniqueOrThrow({ where: { id: equipment.id } });
    expect(operations).toHaveLength(1);
    expect(saved).toMatchObject({ status: EquipmentStatus.ISSUED, employeeId: operations[0].toLocationId });
  });

  it('returns the original operation for an idempotent retry', async () => {
    const { employee, equipment } = await fixture();
    const data = { ...input(employee.id), requestId: randomUUID() };
    const service = new EquipmentIssueService(first);
    const firstResult = await service.issue(equipment.id, data, userId);
    const repeated = await service.issue(equipment.id, data, userId);
    expect(repeated).toEqual(firstResult);
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id, type: OperationType.ISSUE } })).toBe(1);
  });

  it('returns the saved success even after its planned return time has passed', async () => {
    const { employee, equipment } = await fixture();
    const data = input(employee.id);
    const service = new EquipmentIssueService(first);
    const result = await service.issue(equipment.id, data, userId);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(data.plannedReturnAt).getTime() + 1);
    try {
      expect(await service.issue(equipment.id, data, userId)).toEqual(result);
    } finally {
      clock.mockRestore();
    }
  });

  it('serializes simultaneous attempts with one request ID and exposes processing', async () => {
    const { employee, equipment } = await fixture();
    const data = input(employee.id);
    const lock = await holdLock('equipment', equipment.id);
    const firstService = new EquipmentIssueService(first);
    const secondService = new EquipmentIssueService(second);
    const a = firstService.issue(equipment.id, data, userId);
    let b: ReturnType<typeof secondService.issue> | undefined;
    try {
      await waitForLock('first');
      expect(await new EquipmentIssueService(monitor).result(equipment.id, data.requestId, userId))
        .toEqual({ state: 'PROCESSING' });
      b = secondService.issue(equipment.id, data, userId);
      await waitForLock('second');
    } finally {
      lock.unlock();
      await lock.transaction;
    }
    expect(await a).toEqual(await b);
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id, type: OperationType.ISSUE } })).toBe(1);
  });

  it('rejects concurrent reuse of one request ID with another employee', async () => {
    const { employee, equipment } = await fixture();
    const otherEmployee = (await fixture()).employee;
    const data = input(employee.id);
    const lock = await holdLock('equipment', equipment.id);
    const a = new EquipmentIssueService(first).issue(equipment.id, data, userId);
    let b: Promise<unknown> | undefined;
    try {
      await waitForLock('first');
      b = new EquipmentIssueService(second).issue(equipment.id, { ...data, employeeId: otherEmployee.id }, userId)
        .then(() => null, (error: unknown) => error);
      await waitForLock('second');
    } finally {
      lock.unlock();
      await lock.transaction;
    }
    await a;
    expect(await b).toMatchObject({ response: { code: 'REQUEST_ID_CONFLICT' } });
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id, type: OperationType.ISSUE } })).toBe(1);
  });

  it('keeps a confirmed refusal on an idempotent retry after employee state changes', async () => {
    const { employee, equipment } = await fixture();
    await monitor.employee.update({ where: { id: employee.id }, data: { workStatus: EmployeeWorkStatus.DISMISSED } });
    const data = { ...input(employee.id), requestId: randomUUID() };
    const service = new EquipmentIssueService(first);
    await expect(service.issue(equipment.id, data, userId))
      .rejects.toMatchObject({ response: { code: 'EMPLOYEE_NOT_WORKING' } });
    expect(await service.result(equipment.id, data.requestId, userId)).toMatchObject({
      state: 'REJECTED', code: 'EMPLOYEE_NOT_WORKING',
    });
    await monitor.employee.update({ where: { id: employee.id }, data: { workStatus: EmployeeWorkStatus.WORKING } });
    await expect(service.issue(equipment.id, data, userId))
      .rejects.toMatchObject({ response: { code: 'EMPLOYEE_NOT_WORKING' } });
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id } })).toBe(0);
  });

  it('rejects reuse of a request ID with different data and conceals results from other users', async () => {
    const { employee, equipment } = await fixture();
    const data = { ...input(employee.id), requestId: randomUUID() };
    const service = new EquipmentIssueService(first);
    const result = await service.issue(equipment.id, data, userId);
    await expect(service.issue(equipment.id, { ...data, employeeId: randomUUID() }, userId))
      .rejects.toMatchObject({ response: { code: 'REQUEST_ID_CONFLICT' } });
    await expect(service.issue(equipment.id, data, randomUUID()))
      .rejects.toMatchObject({ response: { code: 'REQUEST_ID_CONFLICT' } });
    expect(await service.result(equipment.id, data.requestId, userId))
      .toEqual({ state: 'SUCCEEDED', equipmentId: equipment.id, operationId: result.operationId });
    await expect(service.result(equipment.id, data.requestId, randomUUID()))
      .rejects.toMatchObject({ status: 404 });
  });

  it('does not execute or replay a request after its author’s roles change', async () => {
    const { employee, equipment } = await fixture();
    const data = input(employee.id);
    const service = new EquipmentIssueService(first);
    const result = await service.issue(equipment.id, data, userId, ['Администратор']);
    await expect(service.issue(equipment.id, data, userId, ['Ответственный за оргтехнику']))
      .rejects.toMatchObject({ status: 403, response: { code: 'SESSION_CHANGED' } });
    expect(await service.result(equipment.id, data.requestId, userId))
      .toEqual({ state: 'SUCCEEDED', equipmentId: equipment.id, operationId: result.operationId });
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id } })).toBe(1);
  });

  it('records a final refusal when roles changed before the request was first received', async () => {
    const { employee, equipment } = await fixture();
    const data = input(employee.id);
    const service = new EquipmentIssueService(first);
    await expect(service.issue(equipment.id, data, userId, ['Ответственный за оргтехнику'], ['Администратор']))
      .rejects.toMatchObject({ status: 403, response: { code: 'SESSION_CHANGED' } });
    expect(await service.result(equipment.id, data.requestId, userId)).toMatchObject({
      state: 'REJECTED', code: 'SESSION_CHANGED',
    });
    await expect(service.issue(equipment.id, data, userId, ['Администратор'], ['Администратор']))
      .rejects.toMatchObject({ status: 403, response: { code: 'SESSION_CHANGED' } });
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id } })).toBe(0);
  });

  it('rejects issue when dismissal commits before the employee lock is acquired', async () => {
    const { employee, equipment } = await fixture();
    let unlock!: () => void;
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const release = new Promise<void>((resolve) => { unlock = resolve; });
    const dismissal = blocker.$transaction(async (tx) => {
      await tx.employee.update({ where: { id: employee.id }, data: { workStatus: EmployeeWorkStatus.DISMISSED } });
      locked();
      await release;
    }, { timeout: 10_000 });
    await Promise.race([ready, dismissal]);
    const result = new EquipmentIssueService(first).issue(equipment.id, input(employee.id), userId)
      .then(() => null, (error: unknown) => error);
    try {
      await waitForLock('first');
    } finally {
      unlock();
      await dismissal;
    }
    expect(await result).toMatchObject({
      response: { code: 'EMPLOYEE_NOT_WORKING' },
    });
    expect(await monitor.equipment.findUniqueOrThrow({ where: { id: equipment.id } }))
      .toMatchObject({ status: EquipmentStatus.AVAILABLE, roomId });
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id } })).toBe(0);
  });

  it('blocks dismissal until issue commits, then allows a recheck of assigned equipment', async () => {
    const { employee, equipment } = await fixture();
    const lock = await holdLock('equipment', equipment.id);
    const issue = new EquipmentIssueService(first).issue(equipment.id, input(employee.id), userId);
    const issueResult = issue.then(() => null, (error: unknown) => error);
    let dismissal: Promise<number> | undefined;
    try {
      await waitForLock('first');
      dismissal = second.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM employee WHERE id = ${employee.id}::uuid FOR UPDATE`;
        return tx.equipment.count({ where: { employeeId: employee.id, status: EquipmentStatus.ISSUED } });
      }, { timeout: 10_000 });
      await waitForLock('second');
    } finally {
      lock.unlock();
      await lock.transaction;
    }
    expect(await issueResult).toBeNull();
    expect(await dismissal).toBe(1);
    expect((await monitor.employee.findUniqueOrThrow({ where: { id: employee.id } })).workStatus)
      .toBe(EmployeeWorkStatus.WORKING);
  });

  it('rolls back equipment if operation creation fails', async () => {
    const { employee, equipment } = await fixture();
    await expect(new EquipmentIssueService(first).issue(equipment.id, input(employee.id), randomUUID())).rejects.toThrow();
    expect(await monitor.equipment.findUniqueOrThrow({ where: { id: equipment.id } }))
      .toMatchObject({ status: EquipmentStatus.AVAILABLE, roomId, employeeId: null });
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id } })).toBe(0);
  });

  it('rejects a return time that expires while waiting for the equipment lock', async () => {
    const { employee, equipment } = await fixture();
    const lock = await holdLock('equipment', equipment.id);
    const deadline = Date.now() + 1000;
    const result = new EquipmentIssueService(first).issue(equipment.id, input(employee.id, deadline), userId)
      .then(() => null, (error: unknown) => error);
    try {
      await waitForLock('first');
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now() + 20)));
    } finally {
      lock.unlock();
      await lock.transaction;
    }
    expect(await result).toBeInstanceOf(BadRequestException);
    expect(await monitor.equipment.findUniqueOrThrow({ where: { id: equipment.id } }))
      .toMatchObject({ status: EquipmentStatus.AVAILABLE, roomId });
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id } })).toBe(0);
  });

  it('does not commit an issue when its five-second transaction expires while waiting', async () => {
    const { employee, equipment } = await fixture();
    const lock = await holdLock('equipment', equipment.id);
    const data = input(employee.id);
    const service = new EquipmentIssueService(first);
    const result = service.issue(equipment.id, data, userId)
      .then(() => null, (error: unknown) => error);
    try {
      await waitForLock('first');
      await new Promise((resolve) => setTimeout(resolve, 5200));
    } finally {
      lock.unlock();
      await lock.transaction;
    }
    const error = await result;
    expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(error).toMatchObject({
      code: 'P2028', meta: { operation: 'query', timeout: 5000, timeTaken: expect.any(Number) },
    });
    expect(await monitor.equipment.findUniqueOrThrow({ where: { id: equipment.id } }))
      .toMatchObject({ status: EquipmentStatus.AVAILABLE, roomId, employeeId: null });
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id } })).toBe(0);
    expect(await service.result(equipment.id, data.requestId, userId)).toEqual({ state: 'NOT_FOUND' });
    await expect(service.issue(equipment.id, data, userId, ['changed'], ['changed']))
      .rejects.toMatchObject({ status: 403, response: { code: 'SESSION_CHANGED' } });
    const retried = await service.issue(equipment.id, data, userId);
    expect(await service.result(equipment.id, data.requestId, userId))
      .toEqual({ state: 'SUCCEEDED', equipmentId: equipment.id, operationId: retried.operationId });
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id, type: OperationType.ISSUE } })).toBe(1);
  }, 12_000);

  it('recognizes an actual PostgreSQL deadlock reported by Prisma as P2010', async () => {
    const { employee, equipment } = await fixture();
    const other = await fixture();
    let firstLocked!: () => void;
    let secondLocked!: () => void;
    let proceedFirst!: () => void;
    let proceedSecond!: () => void;
    const firstReady = new Promise<void>((resolve) => { firstLocked = resolve; });
    const secondReady = new Promise<void>((resolve) => { secondLocked = resolve; });
    const firstGate = new Promise<void>((resolve) => { proceedFirst = resolve; });
    const secondGate = new Promise<void>((resolve) => { proceedSecond = resolve; });
    const firstTransaction = first.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM equipment WHERE id = ${equipment.id}::uuid FOR UPDATE`;
      firstLocked();
      await firstGate;
      await tx.$queryRaw`SELECT id FROM equipment WHERE id = ${other.equipment.id}::uuid FOR UPDATE`;
    }, { timeout: 10_000 });
    const firstOutcome = firstTransaction.then(() => null, (error: unknown) => error);
    await Promise.race([firstReady, firstTransaction]);
    const secondTransaction = second.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM equipment WHERE id = ${other.equipment.id}::uuid FOR UPDATE`;
      secondLocked();
      await secondGate;
      await tx.$queryRaw`SELECT id FROM equipment WHERE id = ${equipment.id}::uuid FOR UPDATE`;
    }, { timeout: 10_000 });
    const secondOutcome = secondTransaction.then(() => null, (error: unknown) => error);
    try {
      await Promise.race([secondReady, secondTransaction]);
      proceedFirst();
      await waitForLock('first');
    } finally {
      proceedFirst();
      proceedSecond();
    }
    const errors = (await Promise.all([firstOutcome, secondOutcome])).filter((error) => error !== null);
    expect(errors).toHaveLength(1);
    const error: unknown = errors[0];
    expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(error).toMatchObject({
      code: 'P2010',
      meta: { driverAdapterError: { cause: { kind: 'TransactionWriteConflict', originalCode: '40P01' } } },
    });
    const transaction = vi.spyOn(first, '$transaction').mockRejectedValueOnce(error);
    try {
      await expect(new EquipmentIssueService(first).issue(equipment.id, input(employee.id), userId))
        .rejects.toMatchObject({ response: { code: 'CONCURRENT_MODIFICATION' } });
    } finally {
      transaction.mockRestore();
    }
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id } })).toBe(0);
    expect(await monitor.equipment.findUniqueOrThrow({ where: { id: equipment.id } }))
      .toMatchObject({ status: EquipmentStatus.AVAILABLE, roomId });
  }, 15_000);

  it('rolls back a real issue when PostgreSQL selects it as the deadlock victim', async () => {
    const { employee, equipment } = await fixture();
    let roomLocked!: () => void;
    let proceed!: () => void;
    const ready = new Promise<void>((resolve) => { roomLocked = resolve; });
    const gate = new Promise<void>((resolve) => { proceed = resolve; });
    const blockerTransaction = blocker.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM room WHERE id = ${roomId}::uuid FOR UPDATE`;
      roomLocked();
      await gate;
      await tx.$queryRaw`SELECT id FROM equipment WHERE id = ${equipment.id}::uuid FOR UPDATE`;
    }, { timeout: 10_000 });
    const blockerOutcome = blockerTransaction.then(() => null, (error: unknown) => error);
    await Promise.race([ready, blockerTransaction]);
    const issueOutcome = new EquipmentIssueService(first).issue(equipment.id, input(employee.id), userId)
      .then(() => null, (error: unknown) => error);
    try {
      await waitForLock('first');
    } finally {
      proceed();
    }
    const [issueError, blockerError] = await Promise.all([issueOutcome, blockerOutcome]);
    expect(blockerError).toBeNull();
    expect(issueError).toBeInstanceOf(ConflictException);
    expect(issueError).toMatchObject({ response: { code: 'CONCURRENT_MODIFICATION' } });
    expect(await monitor.equipment.findUniqueOrThrow({ where: { id: equipment.id } }))
      .toMatchObject({ status: EquipmentStatus.AVAILABLE, roomId, employeeId: null });
    expect(await monitor.operation.count({ where: { equipmentId: equipment.id } })).toBe(0);
  }, 15_000);
});
