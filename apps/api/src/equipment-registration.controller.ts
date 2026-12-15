import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Equipment } from '@prisma/client';
import {
  EquipmentListService,
  type EquipmentListResponse,
} from './equipment-list.service.js';
import {
  EquipmentDetailsService,
  type EquipmentDetailsResponse,
  type EmployeeEquipmentDetailsResponse,
} from './equipment-details.service.js';
import { EquipmentRegistrationService } from './equipment-registration.service.js';
import { AuthGuard, type AuthenticatedRequest } from './auth.guard.js';
import { AuthService } from './auth.service.js';

@Controller('equipment')
@UseGuards(AuthGuard)
export class EquipmentRegistrationController {
  constructor(
    private readonly registration: EquipmentRegistrationService,
    private readonly equipmentList: EquipmentListService,
    private readonly equipmentDetails: EquipmentDetailsService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  async getList(
    @Query() query: Record<string, unknown>,
    @Req() request: AuthenticatedRequest,
  ): Promise<EquipmentListResponse> {
    const scope = await this.auth.equipmentAccess(request.user, 'read', request.sourceIp);
    if (scope === 'own') {
      const employeeId = request.user.employeeId;
      if (!employeeId) {
        throw new Error('Verified employee identity is missing');
      }
      return this.equipmentList.listForEmployee(query, employeeId);
    }
    return this.equipmentList.list(query);
  }

  @Get(':id')
  async getDetails(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<EquipmentDetailsResponse | EmployeeEquipmentDetailsResponse> {
    const scope = await this.auth.equipmentAccess(request.user, 'detail', request.sourceIp);
    if (scope === 'own') {
      const employeeId = request.user.employeeId;
      if (!employeeId) {
        throw new Error('Verified employee identity is missing');
      }
      return this.equipmentDetails.getForEmployee(id, employeeId);
    }
    return this.equipmentDetails.getById(id);
  }

  @Post()
  async register(
    @Body() input: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<Equipment> {
    await this.auth.equipmentAccess(request.user, 'register', request.sourceIp);
    return this.registration.register(input, request.user.id);
  }
}
