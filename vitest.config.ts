import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Mismo alias que tsconfig.json ("@/*" → "src/*")
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    // La primera ejecución descarga el binario de MongoDB en memoria
    hookTimeout: 120_000,
    testTimeout: 30_000,
    // Varios módulos fallan al importarse si faltan estas variables
    env: {
      NODE_ENV: "test",
      JWT_SECRET: "test-secret-solo-para-tests",
      MAPS_API_KEY: "test-maps-key",
      GOOGLE_CLIENT_ID: "test-google-client-id",
      // Silencio nocturno desactivado: los tests no deben depender de la hora
      // a la que se ejecutan. Los que lo prueban sustituyen el reloj.
      PARTIDAS_QUIET_FROM_H: "0",
      PARTIDAS_QUIET_UNTIL_H: "0",
      CRON_AUDIENCE: "https://api.test",
      CRON_SERVICE_ACCOUNT: "scheduler@test.iam.gserviceaccount.com",
    },
  },
});
