import apiRoutes from './routes'
import compression from "compression";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";

import { errorHandler } from "@/middleware";
import {
  authLimiter,
  globalLimiter,
  mapsLimiter,
} from "@/middleware/rateLimit";

export const app = express();

// Cloud Run pone un único proxy delante: sin esto req.ip sería la IP del proxy
// y el límite de peticiones se aplicaría a todos los usuarios a la vez.
app.set("trust proxy", 1);

/* Middlewares globales */
app.use(cors());
app.use(helmet());
app.use(compression());
app.use(express.json());
app.use(morgan("dev"));

/* —— Límite de peticiones —— */
app.use(globalLimiter);
app.use("/auth", authLimiter);
app.use("/maps", mapsLimiter);

/* —— Rutas —— */
app.use("/", apiRoutes);

/* —— Handler global de errores —— */
app.use(errorHandler);

