import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';

describe('API application', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('starts and returns 404 for an unknown API route', async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');

    const response = await fetch(`${await app.getUrl()}/api/not-found`);

    expect(response.status).toBe(404);
  });
});
