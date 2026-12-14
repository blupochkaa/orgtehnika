import { Module } from '@nestjs/common';
import { EquipmentRegistrationController } from './equipment-registration.controller.js';
import { EquipmentRegistrationService } from './equipment-registration.service.js';
import { PrismaService } from './prisma.service.js';

@Module({
  controllers: [EquipmentRegistrationController],
  providers: [PrismaService, EquipmentRegistrationService],
  exports: [PrismaService],
})
export class AppModule {}
