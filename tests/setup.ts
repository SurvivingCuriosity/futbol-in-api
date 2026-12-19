import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, vi } from "vitest";

// Ningún test envía correos reales: el código se lee de las llamadas al mock.
vi.mock("@/infra/mailservice", () => ({
  sendVerifyEmail: vi.fn(async () => "test-message-id"),
  sendResetEmail: vi.fn(async () => "test-message-id"),
}));

// Tampoco se envían notificaciones reales: el envío "acepta" todo lo que se le manda
// y los tests leen qué se habría enviado.
vi.mock("@/infra/push.service", () => ({
  PushSender: {
    send: vi.fn(async (messages: { to: string }[]) =>
      messages.map((m) => ({ token: m.to, ok: true }))
    ),
  },
}));

// Lo mismo para los avisos a navegadores
vi.mock("@/infra/webpush.service", () => ({
  WebPushSender: {
    clavePublica: vi.fn(() => "clave-publica-de-prueba"),
    send: vi.fn(async (suscripciones: { endpoint: string }[]) =>
      suscripciones.map((s) => ({ endpoint: s.endpoint, ok: true, caducada: false }))
    ),
  },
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
