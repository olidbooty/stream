import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.js';

export default mergeConfig(
  viteConfig,
  defineConfig({
    // vite.config.ts roots Vite at client/; tests are resolved from the repo root.
    root: '.',
    test: {
      projects: [
        {
          extends: true,
          test: {
            name: 'server',
            environment: 'node',
            include: ['server/**/*.test.ts'],
          },
        },
        {
          extends: true,
          test: {
            name: 'client',
            environment: 'jsdom',
            include: ['client/**/*.test.{ts,tsx}', 'test/**/*.test.ts'],
            // Preact renders state changes at once, as a page module's
            // render() does, so a test can check the page straight after.
            setupFiles: ['client/src/test-setup.ts'],
          },
        },
      ],
      coverage: {
        provider: 'v8',
        include: ['server/**/*.ts', 'client/src/**/*.{ts,tsx}'],
        exclude: ['**/*.test.{ts,tsx}', 'server/index.ts'],
      },
    },
  }),
);
