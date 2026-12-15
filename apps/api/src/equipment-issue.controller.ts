import {
  BadRequestException, ConflictException, Controller, ForbiddenException, Get, Headers, HttpException, Injectable, NotFoundException,
  Param, Post, Body, Req, Res, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { EquipmentStatus, EmployeeWorkStatus, LocationType, OperationType, Prisma } from '@prisma/client';
import type { Response } from 'express';
import { AuthGuard, type AuthenticatedRequest } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { PrismaService } from './prisma.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;

function invalidInput(): BadRequestException {
  return new BadRequestException({ code: 'VALIDATION_ERROR', message: 'Проверьте данные выдачи и срок возврата.' });
}

function sameRoles(left: string[], right: string[]): boolean {
  const first = [...left].sort();
  const second = [...right].sort();
  return first.length === second.length && first.every((role, index) => role === second[index]);
}

function sessionChanged(): ForbiddenException {
  return new ForbiddenException({ code: 'SESSION_CHANGED', message: 'Сессия или права доступа изменились. Проверьте запрос.' });
}

function parseDate(value: unknown): Date {
  if (typeof value !== 'string') throw invalidInput();
  const match = ISO_DATE.exec(value);
  if (!match) throw invalidInput();
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , zone] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(hour, minute, second, 0);
  if (
    month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59
    || calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1
    || calendar.getUTCDate() !== day || (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59))
  ) throw invalidInput();
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw invalidInput();
  return date;
}

@Injectable()
export class EquipmentIssueService {
  constructor(private readonly prisma: PrismaService) {}

  async employees() {
    try {
      return { items: await this.prisma.employee.findMany({
        where: { workStatus: EmployeeWorkStatus.WORKING },
        select: { id: true, surname: true, firstName: true, patronymic: true },
        orderBy: [{ surname: 'asc' }, { firstName: 'asc' }, { patronymic: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      }) };
    } catch (error) {
      this.databaseError(error);
    }
  }

  async issue(id: string, input: unknown, actorUserId: string, actorRoles: string[] = [], expectedRoles = actorRoles) {
    if (!UUID.test(id) || typeof input !== 'object' || input === null || Array.isArray(input)
        || Object.keys(input).length !== 3 || !('employeeId' in input) || !('plannedReturnAt' in input)
        || !('requestId' in input) || typeof input.requestId !== 'string' || !UUID.test(input.requestId)
        || typeof input.employeeId !== 'string' || !UUID.test(input.employeeId)) throw invalidInput();
    id = id.toLowerCase();
    actorUserId = actorUserId.toLowerCase();
    const employeeId = input.employeeId.toLowerCase();
    const requestId = input.requestId.toLowerCase();
    const plannedReturnAt = parseDate(input.plannedReturnAt);
    try {
      await this.prisma.equipmentIssueRequest.createMany({
        data: [{ requestId, actorUserId, actorRoles: [...expectedRoles].sort(), equipmentId: id, employeeId, plannedReturnAt, state: 'PROCESSING' }],
        skipDuplicates: true,
      });
      const result = await this.prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${requestId}::text, 0))::text`;
        await transaction.$queryRaw`SELECT request_id FROM equipment_issue_request WHERE request_id = ${requestId}::uuid FOR UPDATE`;
        const request = await transaction.equipmentIssueRequest.findUniqueOrThrow({ where: { requestId } });
        if (request.actorUserId !== actorUserId || request.equipmentId !== id || request.employeeId !== employeeId
            || request.plannedReturnAt.getTime() !== plannedReturnAt.getTime()) {
          throw new ConflictException({ code: 'REQUEST_ID_CONFLICT', message: 'Идентификатор запроса уже используется для других данных.' });
        }
        if (!sameRoles(request.actorRoles, expectedRoles)) throw sessionChanged();
        if (!sameRoles(request.actorRoles, actorRoles)) {
          if (request.state !== 'PROCESSING') throw sessionChanged();
          const error = sessionChanged();
          const body = error.getResponse();
          if (typeof body !== 'object' || body === null || !('code' in body) || !('message' in body)
              || typeof body.code !== 'string' || typeof body.message !== 'string') throw error;
          await transaction.equipmentIssueRequest.update({
            where: { requestId }, data: {
              state: 'REJECTED', errorStatus: error.getStatus(), errorCode: body.code, errorMessage: body.message,
            },
          });
          return { success: false as const, status: error.getStatus(), code: body.code, message: body.message };
        }
        if (request.state === 'SUCCEEDED' && request.operationId) {
          return { success: true as const, operationId: request.operationId };
        }
        if (request.state === 'REJECTED' && request.errorStatus && request.errorCode && request.errorMessage) {
          return { success: false as const, status: request.errorStatus, code: request.errorCode, message: request.errorMessage };
        }
        try {
        if (plannedReturnAt.getTime() <= Date.now()) throw invalidInput();
        const [employee] = await transaction.$queryRaw<Array<{
          id: string; working: boolean; surname: string; firstName: string; patronymic: string | null;
        }>>`
          SELECT "id", "work_status" = 'работает' AS "working", "surname",
                 "first_name" AS "firstName", "patronymic"
          FROM "employee" WHERE "id" = ${employeeId}::uuid FOR SHARE
        `;
        if (!employee) throw new NotFoundException({ code: 'EMPLOYEE_NOT_FOUND', message: 'Сотрудник не найден.' });
        if (!employee.working) throw new ConflictException({ code: 'EMPLOYEE_NOT_WORKING', message: 'Сотрудник больше не работает.' });
        const [equipment] = await transaction.$queryRaw<Array<{
          id: string; available: boolean; functional: boolean; roomId: string | null; warehouseId: string | null;
        }>>`
          SELECT "id", "status" = 'доступна' AS "available", "technical_state" = 'исправна' AS "functional",
                 "room_id" AS "roomId", "warehouse_id" AS "warehouseId"
          FROM "equipment" WHERE "id" = ${id}::uuid FOR UPDATE
        `;
        if (!equipment) throw new NotFoundException({ code: 'EQUIPMENT_NOT_FOUND', message: 'Оборудование не найдено.' });
        if (!equipment.available || !equipment.functional) {
          throw new ConflictException({ code: 'EQUIPMENT_NOT_AVAILABLE', message: 'Оборудование недоступно для выдачи.' });
        }
        const locationId = equipment.roomId ?? equipment.warehouseId;
        if (!locationId || (!!equipment.roomId === !!equipment.warehouseId)) throw new Error('Invalid equipment location');
        const [location] = equipment.roomId
          ? await transaction.$queryRaw<Array<{ id: string; name: string }>>`
              SELECT "id", "name" FROM "room" WHERE "id" = ${locationId}::uuid FOR SHARE
            `
          : await transaction.$queryRaw<Array<{ id: string; name: string }>>`
              SELECT "id", "name" FROM "warehouse" WHERE "id" = ${locationId}::uuid FOR SHARE
            `;
        if (!location) throw new Error('Equipment location is missing');
        const occurredAt = new Date();
        if (plannedReturnAt.getTime() <= occurredAt.getTime()) throw invalidInput();
        await transaction.equipment.update({
          where: { id },
          data: { status: EquipmentStatus.ISSUED, employeeId, roomId: null, warehouseId: null, repairOrganizationId: null },
        });
        const operation = await transaction.operation.create({
          data: {
            equipmentId: id, actorUserId, type: OperationType.ISSUE, occurredAt, plannedReturnAt,
            fromLocationType: equipment.roomId ? LocationType.ROOM : LocationType.WAREHOUSE,
            fromLocationId: location.id, fromLocationLabel: location.name,
            toLocationType: LocationType.EMPLOYEE, toLocationId: employee.id,
            toLocationLabel: [employee.surname, employee.firstName, employee.patronymic].filter((part) => part !== null).join(' '),
            statusBefore: EquipmentStatus.AVAILABLE, statusAfter: EquipmentStatus.ISSUED,
            technicalStateBefore: null, technicalStateAfter: null,
          },
        });
        await transaction.equipmentIssueRequest.update({
          where: { requestId }, data: { state: 'SUCCEEDED', operationId: operation.id },
        });
        return { success: true as const, operationId: operation.id };
        } catch (error) {
          if (!(error instanceof HttpException)) throw error;
          const body = error.getResponse();
          if (typeof body !== 'object' || body === null || !('code' in body) || !('message' in body)
              || typeof body.code !== 'string' || typeof body.message !== 'string') throw error;
          const status = error.getStatus();
          await transaction.equipmentIssueRequest.update({
            where: { requestId }, data: { state: 'REJECTED', errorStatus: status, errorCode: body.code, errorMessage: body.message },
          });
          return { success: false as const, status, code: body.code, message: body.message };
        }
      }, { timeout: 5000 });
      if (!result.success) {
        const body = { code: result.code, message: result.message };
        if (result.status === 400) throw new BadRequestException(body);
        if (result.status === 403) throw new ForbiddenException(body);
        if (result.status === 404) throw new NotFoundException(body);
        if (result.status === 409) throw new ConflictException(body);
        throw new HttpException(body, result.status);
      }
      return { equipmentId: id, operationId: result.operationId, status: EquipmentStatus.ISSUED };
    } catch (error) {
      this.databaseError(error);
    }
  }

  async result(id: string, requestId: string, actorUserId: string) {
    if (!UUID.test(id) || !UUID.test(requestId)) throw invalidInput();
    id = id.toLowerCase();
    requestId = requestId.toLowerCase();
    actorUserId = actorUserId.toLowerCase();
    try {
      return await this.prisma.$transaction(async (transaction) => {
        let request = await transaction.equipmentIssueRequest.findUnique({ where: { requestId } });
        if (!request) return { state: 'NOT_FOUND' as const };
        if (request.actorUserId !== actorUserId || request.equipmentId !== id) {
          throw new NotFoundException({ code: 'NOT_FOUND', message: 'Запрос не найден.' });
        }
        if (request.state === 'PROCESSING') {
          const [lock] = await transaction.$queryRaw<Array<{ acquired: boolean }>>`
            SELECT pg_try_advisory_xact_lock(hashtextextended(${requestId}::text, 0)) AS acquired
          `;
          if (!lock.acquired) return { state: 'PROCESSING' as const };
          request = await transaction.equipmentIssueRequest.findUnique({ where: { requestId } });
          if (!request) return { state: 'NOT_FOUND' as const };
          if (request.actorUserId !== actorUserId || request.equipmentId !== id) {
            throw new NotFoundException({ code: 'NOT_FOUND', message: 'Запрос не найден.' });
          }
        }
        if (request.state === 'SUCCEEDED' && request.operationId) {
          return { state: 'SUCCEEDED' as const, equipmentId: id, operationId: request.operationId };
        }
        if (request.state === 'REJECTED' && request.errorCode && request.errorMessage) {
          return { state: 'REJECTED' as const, code: request.errorCode, message: request.errorMessage };
        }
        return { state: 'NOT_FOUND' as const };
      });
    } catch (error) {
      this.databaseError(error);
    }
  }

  private databaseError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientInitializationError
        || (error instanceof Prisma.PrismaClientKnownRequestError
          && (['P1001', 'P1002', 'P1017'].includes(error.code) || this.rawConnectionError(error)))) {
      throw new ServiceUnavailableException({ code: 'DATABASE_UNAVAILABLE', message: 'База данных временно недоступна. Повторите попытку позже.' });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError
        && (error.code === 'P2034' || this.rawTransactionConflict(error))) {
      throw new ConflictException({ code: 'CONCURRENT_MODIFICATION', message: 'Данные изменились одновременно. Повторите попытку.' });
    }
    throw error;
  }

  private rawConnectionError(error: Prisma.PrismaClientKnownRequestError): boolean {
    const adapter = error.meta?.driverAdapterError;
    if (error.code !== 'P2010' || !adapter || typeof adapter !== 'object' || !('cause' in adapter)) return false;
    const cause = adapter.cause;
    return !!cause && typeof cause === 'object' && 'kind' in cause && cause.kind === 'DatabaseNotReachable';
  }

  private rawTransactionConflict(error: Prisma.PrismaClientKnownRequestError): boolean {
    const adapter = error.meta?.driverAdapterError;
    if (error.code !== 'P2010' || !adapter || typeof adapter !== 'object' || !('cause' in adapter)) return false;
    const cause = adapter.cause;
    return !!cause && typeof cause === 'object' && 'kind' in cause && cause.kind === 'TransactionWriteConflict';
  }
}

@Controller('equipment-issue')
@UseGuards(AuthGuard)
export class EquipmentIssueEmployeesController {
  constructor(private readonly service: EquipmentIssueService, private readonly auth: AuthService) {}

  @Get('employees')
  async list(@Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response) {
    await this.auth.equipmentAccess(request.user, 'issue', request.sourceIp);
    response.setHeader('Cache-Control', 'no-store');
    return this.service.employees();
  }
}

@Controller('equipment')
@UseGuards(AuthGuard)
export class EquipmentIssueController {
  constructor(private readonly service: EquipmentIssueService, private readonly auth: AuthService) {}

  @Post(':id/issue')
  async issue(@Param('id') id: string, @Body() input: unknown, @Req() request: AuthenticatedRequest,
    @Headers('x-issue-roles') expectedRoles?: string) {
    await this.auth.equipmentAccess(request.user, 'issue', request.sourceIp);
    let parsedRoles = request.user.roles;
    if (expectedRoles !== undefined) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(decodeURIComponent(expectedRoles));
      } catch {
        throw invalidInput();
      }
      if (!Array.isArray(parsed) || !parsed.every((role: unknown) => typeof role === 'string')) throw invalidInput();
      parsedRoles = parsed;
    }
    return this.service.issue(id, input, request.user.id, request.user.roles, parsedRoles);
  }

  @Get(':id/issue-requests/:requestId')
  async result(@Param('id') id: string, @Param('requestId') requestId: string, @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response) {
    await this.auth.equipmentAccess(request.user, 'issue', request.sourceIp);
    response.setHeader('Cache-Control', 'no-store');
    return this.service.result(id, requestId, request.user.id);
  }
}
