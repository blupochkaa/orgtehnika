import { Injectable } from '@nestjs/common';
import { isIP } from 'node:net';
import type { Request } from 'express';
import { getSourceIp } from './source-ip.js';

@Injectable()
export class AuthConfig {
  readonly trustedProxies: string[];

  constructor() {
    this.trustedProxies = (process.env.AUTH_TRUSTED_PROXIES ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (this.trustedProxies.some((value) => !isIP(value) || value.includes('%'))) {
      throw new Error('Invalid trusted proxy configuration');
    }
  }

  sourceIp(request: Request): string {
    return getSourceIp(
      request.socket.remoteAddress,
      request.get('x-forwarded-for'),
      this.trustedProxies,
    );
  }
}
