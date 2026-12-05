import { loadEnvFile } from "node:process";

import { defineConfig } from "drizzle-kit";

// Loads api/.env when present; it never overrides variables already set (e.g. by Infisical).
try {
  loadEnvFile();
} catch (error) {
  if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
    throw error;
  }
}

const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required for db:push");
}

export default defineConfig({
  dbCredentials: {
    url: databaseUrl,
  },
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  verbose: true,
});
