import dns from "node:dns";
import mongoose from "mongoose";
import { MONGO } from "@/config";

// En Windows, ICS/Mobile Hotspot puede registrar 127.0.0.1 como DNS del sistema,
// lo que rompe el lookup SRV de "mongodb+srv://" (ECONNREFUSED). Forzamos DNS públicos.
dns.setServers(["8.8.8.8", "1.1.1.1"]);

/** Flag interno para evitar doble conexión en tests con watch o al hacer hot‑reload */
let isConnected = false;

/** Conecta (idempotente) y devuelve la instancia de mongoose */
export const connectDB = async () => {
  if (isConnected) return mongoose;

  if (!MONGO.URI) {
    throw new Error("Falta la URI de MongoDB para este entorno");
  }

  // Recomendación Mongoose ≥ 8
  mongoose.set("strictQuery", true);

  await mongoose.connect(MONGO.URI, {
    // Ajusta según tu carga; valores por defecto ya son seguros
    maxPoolSize: 10,
    autoIndex: false, // los índices se crean con `npm run db:indexes`, no en runtime
  });

  isConnected = true;

  // Si alguien cierra la conexión, marcamos el flag
  mongoose.connection.on("disconnected", () => {
    isConnected = false;
  });

  console.log(`🚀 Base de datos conectada`);

  return mongoose;
};

/** Desconexión limpia: útil en tests o shutdowns controlados */
export const disconnectDB = async () => {
  if (isConnected) {
    await mongoose.disconnect();
    isConnected = false;
  }
};
