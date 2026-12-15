import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { AuthConfig } from './auth-config.js';
import { configureAuthHttp } from './auth-http.js';
import { AuthService } from './auth.service.js';
import { loadProjectEnvironment } from './environment.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(AuthConfig);
  const allowedOrigin = process.env.AUTH_ALLOWED_ORIGIN ?? '';
  const listenHost = process.env.HOST ?? '127.0.0.1';
  const localInsecure = process.env.AUTH_LOCAL_INSECURE === 'true';
  configureAuthHttp(app, {
    secret: process.env.AUTH_SESSION_SECRET ?? '',
    allowedOrigin,
    localInsecure,
    listenHost,
  }, config.trustedProxies, async (request) => {
    await app.get(AuthService).recordCsrfRejection(config.sourceIp(request), request.session?.userId);
  });
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3000), listenHost);
}

loadProjectEnvironment();
void bootstrap();
