import { ArgumentsHost, Catch, HttpException, Injectable, Logger } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';

@Catch()
@Injectable()
export class EquipmentIssueExceptionFilter extends BaseExceptionFilter {
  private readonly issueLogger = new Logger('EquipmentIssue');

  constructor(adapterHost: HttpAdapterHost) {
    super(adapterHost.httpAdapter);
  }

  override catch(error: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<Request>();
    const isIssueRoute = (request.method === 'GET' && request.path === '/api/equipment-issue/employees')
      || (request.method === 'GET' && /^\/api\/equipment\/[^/]+\/issue-requests\/[^/]+$/.test(request.path))
      || (request.method === 'POST' && /^\/api\/equipment\/[^/]+\/issue$/.test(request.path));
    if (!isIssueRoute) {
      super.catch(error, host);
      return;
    }
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (typeof body === 'object' && body !== null && 'code' in body && 'message' in body
          && typeof body.code === 'string' && typeof body.message === 'string') {
        response.status(error.getStatus()).json({ code: body.code, message: body.message });
        return;
      }
      if (error.getStatus() === 400) {
        response.status(400).json({ code: 'VALIDATION_ERROR', message: 'Проверьте данные запроса.' });
        return;
      }
    }
    this.issueLogger.error('Unexpected error while processing equipment issue');
    response.status(500).json({ code: 'INTERNAL_ERROR', message: 'Не удалось выполнить запрос. Повторите попытку позже.' });
  }
}
