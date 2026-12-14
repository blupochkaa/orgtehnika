import { defineConfig } from 'vitest/config';
import { loadProjectEnvironment } from './src/environment.js';

loadProjectEnvironment();

export default defineConfig({
  test: {
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
  },
});
