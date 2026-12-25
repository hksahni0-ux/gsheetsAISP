import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    coverage: { include: ['extension/lib/**', 'apps-script/src/bridge.js'], reporter: ['text', 'html'] },
  },
});
