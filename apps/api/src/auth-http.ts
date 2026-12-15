import { ForbiddenException, Logger, type INestApplication } from '@nestjs/common';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import session from 'express-session';
import { getCsrfToken, verifyCsrf } from './auth-csrf.js';
import { AuthSessionStore } from './auth-session-store.js';

const logger = new Logger('AuthCsrf');
const SESSION_MS = 8 * 60 * 60 * 1000;

export interface AuthHttpConfig {
  secret: string;
  allowedOrigin: string;
  localInsecure: boolean;
  listenHost: string;
}

export function configureAuthHttp(
  app: INestApplication,
  config: AuthHttpConfig,
  trustedProxies: string[],
  recordRejection: (request: Request) => Promise<void>,
): void {
  const sessionMiddleware = createAuthSessionMiddleware(config, new AuthSessionStore());
  app.getHttpAdapter().getInstance().set('trust proxy', trustedProxies);
  app.use(sessionMiddleware);
  app.use(createCsrfMiddleware(config.allowedOrigin, recordRejection));
}

export function createAuthSessionMiddleware(
  config: AuthHttpConfig,
  store: AuthSessionStore,
): RequestHandler {
  if (!config.secret) {
    throw new Error('A session secret is required');
  }
  const origin = new URL(config.allowedOrigin);
  if (origin.origin !== config.allowedOrigin) {
    throw new Error('The allowed origin must be a browser origin');
  }
  if (config.localInsecure) {
    const loopbackOrigin = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
    const loopbackHost = ['127.0.0.1', '::1'].includes(config.listenHost);
    if (origin.protocol !== 'http:' || !loopbackOrigin || !loopbackHost) {
      throw new Error('Insecure cookies are allowed only for a local loopback server and origin');
    }
  } else if (origin.protocol !== 'https:') {
    throw new Error('The allowed origin must use HTTPS');
  }

  return session({
    secret: config.secret,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: false,
    cookie: {
      httpOnly: true,
      sameSite: 'strict',
      secure: !config.localInsecure,
      maxAge: SESSION_MS,
    },
    genid: (req) => {
      if (!req.res) {
        throw new Error('A response is required to manage a session');
      }
      const id = store.createSessionId();
      req.res.once('finish', () => store.discardUnsaved(id));
      req.res.once('close', () => store.discardUnsaved(id));
      return id;
    },
  });
}

export function createCsrfMiddleware(
  allowedOrigin: string,
  recordRejection: (request: Request) => Promise<void>,
): RequestHandler {
  return (req, _res, next) => {
    try {
      verifyCsrf(req.method, req.get('origin'), req.get('x-csrf-token'), req.session, allowedOrigin);
    } catch (error) {
      if (!(error instanceof ForbiddenException)) {
        next(error);
        return;
      }
      void Promise.resolve()
        .then(() => recordRejection(req))
        .catch(() => logger.error('Failed to record a CSRF rejection'))
        .then(() => next(error));
      return;
    }
    next();
  };
}

export function csrfTokenEndpoint(req: Request, res: Response, next: NextFunction): void {
  const csrfToken = getCsrfToken(req.session);
  req.session.save((error: Error) => {
    if (error) {
      next(error);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ csrfToken });
  });
}
