import { defineConfig } from 'vitest/config';

// Firestore rules tests. They need the Firestore emulator (Java 21+), so they are
// not part of `npm test`: run `npm run test:rules`.
export default defineConfig({
    test: {
        environment: 'node',
        include: ['rules/**/*.test.ts'],
        fileParallelism: false,
        testTimeout: 20_000,
        hookTimeout: 30_000,
    },
});
