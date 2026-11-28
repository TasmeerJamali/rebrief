import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Unit tests run in jsdom against the BROWSER build of the Firebase AI Logic SDK, the build the
// app ships. Left alone, Node resolution would pick the SDK's server build, which has no
// on-device (Prompt API) adapter at all and would make every hybrid test meaningless.
const firebaseAiBrowserBuild = path.resolve(
  import.meta.dirname,
  'node_modules/@firebase/ai/dist/esm/index.esm.js',
);

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx'],
    alias: [{ find: /^@firebase\/ai$/, replacement: firebaseAiBrowserBuild }],
    server: { deps: { inline: [/firebase/] } },
  },
});
