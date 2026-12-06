import dotenv from "dotenv";
dotenv.config({
  path: ".env",
});

// SERVER
export const DEVELOPMENT = process.env.NODE_ENV === "development";
export const TEST = process.env.NODE_ENV === "test";

export const SERVER_HOSTNAME = process.env.SERVER_HOSTNAME ?? "localhost";
export const SERVER_PORT = process.env.PORT
  ? Number(process.env.PORT)
  : 4000;

export const SERVER = {
  HOSTNAME: SERVER_HOSTNAME,
  PORT: SERVER_PORT,
};

// DATABASE
// En test nunca se cae a la base de datos de producción: los tests conectan
// por su cuenta a una base en memoria (o a MONGODB_URI_TEST si se define).
const mongoUri = TEST
  ? process.env.MONGODB_URI_TEST
  : DEVELOPMENT
    ? process.env.MONGODB_URI
    : process.env.MONGODB_URI_PROD;

export const MONGO = {
  URI: mongoUri ?? "",
};
