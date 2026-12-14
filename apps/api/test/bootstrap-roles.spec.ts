import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function runDocker(args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8' });
}

describe('PostgreSQL role bootstrap', () => {
  it('revokes memberships granted to and from application roles', async () => {
    const containerName = `orgtehnika-role-bootstrap-${randomUUID()}`;
    const runtimePassword = randomUUID();
    const migratorPassword = randomUUID();
    const adminPassword = randomUUID();
    const postgresDirectory = fileURLToPath(new URL('../../../infra/postgres/', import.meta.url));
    let containerStarted = false;

    try {
      runDocker([
        'run',
        '--detach',
        '--name',
        containerName,
        '--env',
        'POSTGRES_USER=bootstrap',
        '--env',
        `POSTGRES_PASSWORD=${adminPassword}`,
        '--env',
        'POSTGRES_DB=bootstrap_test',
        '--volume',
        `${postgresDirectory}:/bootstrap:ro`,
        'postgres:17-alpine',
      ]);
      containerStarted = true;

      let ready = false;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        try {
          runDocker([
            'exec',
            containerName,
            'pg_isready',
            '--host',
            '127.0.0.1',
            '--username',
            'bootstrap',
            '--dbname',
            'bootstrap_test',
          ]);
          ready = true;
          break;
        } catch (error) {
          if (attempt === 29) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
      }

      expect(ready).toBe(true);

      runDocker([
        'exec',
        containerName,
        'psql',
        '-X',
        '--set=ON_ERROR_STOP=1',
        '--username',
        'bootstrap',
        '--dbname',
        'bootstrap_test',
        '--command',
        `
          CREATE ROLE app_runtime LOGIN PASSWORD '${runtimePassword}';
          CREATE ROLE db_migrator LOGIN PASSWORD '${migratorPassword}';
          CREATE ROLE legacy_group NOLOGIN;
          CREATE ROLE legacy_runtime_member NOLOGIN;
          CREATE ROLE legacy_migrator_member NOLOGIN;
          GRANT legacy_group TO app_runtime, db_migrator;
          GRANT app_runtime TO legacy_runtime_member;
          GRANT db_migrator TO legacy_migrator_member;
        `,
      ]);

      // Windows checkouts may expose this mounted script with CRLF endings.
      runDocker([
        'exec',
        '--env',
        'POSTGRES_HOST=127.0.0.1',
        '--env',
        'POSTGRES_DB=bootstrap_test',
        '--env',
        'POSTGRES_USER=bootstrap',
        '--env',
        `POSTGRES_PASSWORD=${adminPassword}`,
        '--env',
        `APP_RUNTIME_PASSWORD=${runtimePassword}`,
        '--env',
        `DB_MIGRATOR_PASSWORD=${migratorPassword}`,
        '--env',
        'SHADOW_DATABASE_NAME=bootstrap_shadow',
        containerName,
        '/bin/sh',
        '-c',
        "tr -d '\\015' < /bootstrap/ensure-database-roles.sh > /tmp/ensure-database-roles.sh && /bin/sh /tmp/ensure-database-roles.sh",
      ]);

      const remainingMemberships = runDocker([
        'exec',
        containerName,
        'psql',
        '-X',
        '--tuples-only',
        '--no-align',
        '--username',
        'bootstrap',
        '--dbname',
        'bootstrap_test',
        '--command',
        `
          SELECT count(*)
          FROM pg_auth_members
          WHERE member IN ('app_runtime'::regrole, 'db_migrator'::regrole)
             OR roleid IN ('app_runtime'::regrole, 'db_migrator'::regrole)
        `,
      ]);

      expect(remainingMemberships.trim()).toBe('0');
    } finally {
      if (containerStarted) {
        runDocker(['rm', '--force', '--volumes', containerName]);
      }
    }
  }, 120_000);
});
