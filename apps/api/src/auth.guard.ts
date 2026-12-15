import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { AuthConfig } from './auth-config.js';
import { AuthService, type AuthIdentity } from './auth.service.js';

export interface AuthenticatedRequest extends Request {
  user: AuthIdentity;
  sourceIp: string;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly config: AuthConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const sourceIp = this.config.sourceIp(request);
    request.user = await this.auth.currentUser(request.session?.userId, sourceIp);
    request.sourceIp = sourceIp;
    return true;
  }
}
