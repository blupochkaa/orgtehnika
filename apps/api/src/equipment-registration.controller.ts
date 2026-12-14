import {
  Body,
  Controller,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Equipment } from '@prisma/client';
import { EquipmentRegistrationService } from './equipment-registration.service.js';

interface AuthenticatedRequest extends Request {
  user?: { id?: unknown };
}

@Controller('equipment')
export class EquipmentRegistrationController {
  constructor(private readonly registration: EquipmentRegistrationService) {}

  @Post()
  register(
    @Body() input: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<Equipment> {
    const userId = request.user?.id;
    if (typeof userId !== 'string' || !isUuid(userId)) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Для регистрации требуется авторизованная пользовательская сессия.',
      });
    }

    return this.registration.register(input, userId);
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
