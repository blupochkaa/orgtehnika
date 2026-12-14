import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Equipment } from '@prisma/client';
import {
  EquipmentListService,
  type EquipmentListResponse,
} from './equipment-list.service.js';
import {
  EquipmentDetailsService,
  type EquipmentDetailsResponse,
} from './equipment-details.service.js';
import { EquipmentRegistrationService } from './equipment-registration.service.js';

interface AuthenticatedRequest extends Request {
  user?: { id?: unknown };
}

@Controller('equipment')
export class EquipmentRegistrationController {
  constructor(
    private readonly registration: EquipmentRegistrationService,
    private readonly equipmentList: EquipmentListService,
    private readonly equipmentDetails: EquipmentDetailsService,
  ) {}

  @Get()
  getList(
    @Query() query: Record<string, unknown>,
  ): Promise<EquipmentListResponse> {
    return this.equipmentList.list(query);
  }

  @Get(':id')
  getDetails(@Param('id') id: string): Promise<EquipmentDetailsResponse> {
    return this.equipmentDetails.getById(id);
  }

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
