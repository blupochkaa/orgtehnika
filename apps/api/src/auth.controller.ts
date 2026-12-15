import { BadRequestException, Body, Controller, Get, Next, Post, Req, Res } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AuthConfig } from './auth-config.js';
import { getCsrfToken } from './auth-csrf.js';
import { csrfTokenEndpoint } from './auth-http.js';
import { AuthService, type AuthIdentity } from './auth.service.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: AuthConfig,
  ) {}

  @Get('csrf')
  csrf(@Req() req: Request, @Res() res: Response, @Next() next: NextFunction): void {
    csrfTokenEndpoint(req, res, next);
  }

  @Post('login')
  async login(@Body() body: unknown, @Req() req: Request, @Res() res: Response): Promise<void> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR', message: 'Некорректные данные для входа.',
      });
    }
    if (!req.session) {
      throw new Error('Session middleware is required');
    }
    const input: { username?: unknown; password?: unknown } = body;
    const identity = await this.auth.authenticate(input.username, input.password, this.config.sourceIp(req));
    await new Promise<void>((resolve, reject) => {
      req.session.regenerate((error: Error) => error ? reject(error) : resolve());
    });
    req.session.userId = identity.id;
    await new Promise<void>((resolve, reject) => {
      req.session.save((error: Error) => error ? reject(error) : resolve());
    });
    res.status(200).json(publicIdentity(identity));
  }

  @Get('session')
  async session(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<ReturnType<typeof publicIdentity>> {
    const identity = await this.auth.currentUser(req.session?.userId, this.config.sourceIp(req));
    const csrfToken = getCsrfToken(req.session);
    await new Promise<void>((resolve, reject) => {
      req.session.save((error: Error) => error ? reject(error) : resolve());
    });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-CSRF-Token', csrfToken);
    return publicIdentity(identity);
  }

  @Post('logout')
  async logout(@Req() req: Request, @Res() res: Response): Promise<void> {
    if (!req.session) {
      throw new Error('Session middleware is required');
    }
    await new Promise<void>((resolve, reject) => {
      req.session.destroy((error: Error) => error ? reject(error) : resolve());
    });
    res.clearCookie('connect.sid', { path: '/' });
    res.status(204).end();
  }
}

function publicIdentity(identity: AuthIdentity): Pick<AuthIdentity, 'id' | 'username' | 'roles'> {
  return { id: identity.id, username: identity.username, roles: identity.roles };
}
