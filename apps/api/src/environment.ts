import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const projectEnvironmentPath = fileURLToPath(new URL('../../../.env', import.meta.url));

export function loadProjectEnvironment(): void {
  if (existsSync(projectEnvironmentPath)) {
    process.loadEnvFile(projectEnvironmentPath);
  }
}
