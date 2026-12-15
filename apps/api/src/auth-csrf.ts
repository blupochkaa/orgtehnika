import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import type session from 'express-session';

export function getCsrfToken(data: session.SessionData): string {
  if (!data.csrfToken) {
    data.csrfToken = randomBytes(32).toString('base64url');
  }
  return data.csrfToken;
}

export function verifyCsrf(
  method: string,
  origin: string | undefined,
  token: string | undefined,
  data: session.SessionData,
  allowedOrigin: string,
): void {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return;
  }
  const expected = data.csrfToken;
  if (
    !origin || origin === 'null' || origin !== allowedOrigin
    || !token || !expected || !/^[A-Za-z0-9_-]{43}$/.test(token)
    || !/^[A-Za-z0-9_-]{43}$/.test(expected)
    || !timingSafeEqual(Buffer.from(token), Buffer.from(expected))
  ) {
    throw new ForbiddenException({
      code: 'CSRF_REJECTED',
      message: 'Не удалось проверить безопасность запроса.',
    });
  }
}
