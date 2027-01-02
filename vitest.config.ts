import typegpu from 'unplugin-typegpu/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [typegpu()],
  test: {
    environment: 'node',
    // The timed physics test must not compete with other simulations.
    fileParallelism: false,
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
  },
});
