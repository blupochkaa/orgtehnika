import { Module } from '@nestjs/common';
import { EquipmentRegistrationController } from './equipment-registration.controller.js';
import { EquipmentListService } from './equipment-list.service.js';
import { EquipmentRegistrationService } from './equipment-registration.service.js';
import { PrismaService } from './prisma.service.js';

@Module({
  controllers: [EquipmentRegistrationController],
  providers: [PrismaService, EquipmentListService, EquipmentRegistrationService],
  exports: [PrismaService],
})
export class AppModule {}
