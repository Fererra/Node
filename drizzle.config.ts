import { defineConfig } from 'drizzle-kit';

// `npx drizzle-kit generate` writes SQL migrations to migrations/schema/ from the
// schema. Since Lab 4 the image applies migrations on start (ADR-0007,
// src/app/main.ts); `npm run db:migrate` is for tests and local use.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/shared/db/schema/index.ts',
  out: './migrations/schema',
  ...(process.env.DATABASE_URL
    ? { dbCredentials: { url: process.env.DATABASE_URL } }
    : {}),
});
