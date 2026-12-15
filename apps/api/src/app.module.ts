import { Module } from '@nestjs/common';
import { EquipmentRegistrationController } from './equipment-registration.controller.js';
import { EquipmentRegistrationLocationsController, EquipmentRegistrationLocationsService } from './equipment-registration-locations.controller.js';
import { EquipmentDetailsService } from './equipment-details.service.js';
import { EquipmentListService } from './equipment-list.service.js';
import { EquipmentRegistrationService } from './equipment-registration.service.js';
import { PrismaService } from './prisma.service.js';
import { AuthConfig } from './auth-config.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { LoginAttemptLimiter } from './login-attempt-limiter.js';

@Module({
  controllers: [EquipmentRegistrationController, EquipmentRegistrationLocationsController, AuthController],
  providers: [
    PrismaService,
    AuthConfig,
    AuthGuard,
    AuthService,
    LoginAttemptLimiter,
    EquipmentDetailsService,
    EquipmentListService,
    EquipmentRegistrationService,
    EquipmentRegistrationLocationsService,
  ],
  exports: [PrismaService],
})
export class AppModule {}
