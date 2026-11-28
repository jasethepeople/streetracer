import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/vehicle/scripts/*.bench.ts'],
    environment: 'node',
  },
});
