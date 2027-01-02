import { defineConfig } from 'vitest/config'

/**
 * Root Vitest configuration. Vitest 4+ replaced the separate workspace file
 * (`vitest.workspace.ts` / `--workspace`) with `test.projects`:
 *   - client: Vue components + Pinia stores in jsdom (vitest.client.config.ts)
 *   - server: Express routes + server libs in node   (vitest.server.config.ts)
 * Both run in parallel with `npm test`. E2E tests live in tests/e2e/ and run
 * separately under Playwright (`npm run test:e2e`).
 *
 * Coverage is a root-level option in projects mode, so it covers both the SPA
 * and the server here.
 */
export default defineConfig({
  test: {
    projects: ['./vitest.client.config.ts', './vitest.server.config.ts'],
    coverage: {
      provider: 'v8',
      include:  ['src/**/*.{ts,vue}', 'server/**/*.js'],
      exclude:  ['src/main.ts', 'src/router/**', 'server/index.js'],
      reporter: ['text', 'lcov', 'html'],
    },
  },
})
