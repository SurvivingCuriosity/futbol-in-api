import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, vi } from "vitest";

// Ningún test envía correos reales: el código se lee de las llamadas al mock.
vi.mock("@/infra/mailservice", () => ({
  sendVerifyEmail: vi.fn(async () => "test-message-id"),
}));

let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  mongoose.set("strictQuery", true);
  await mongoose.connect(mongo.getUri(), { autoIndex: false });

  // Igual que `npm run db:indexes -- --apply` en un entorno real
  // Importar la app registra todos los modelos.
  await import("@/index");
  for (const model of Object.values(mongoose.models)) {
    await model.createIndexes();
  }
});

afterEach(async () => {
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
  vi.clearAllMocks();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
