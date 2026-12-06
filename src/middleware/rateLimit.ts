import { fail } from "@/utils/ApiResponse";
import { Request } from "express";
import rateLimit from "express-rate-limit";

const MESSAGE = "Demasiadas peticiones. Inténtalo de nuevo en unos minutos.";

/**
 * Limitador en memoria (por instancia). En Cloud Run con varias instancias el
 * límite real es aproximado, suficiente para frenar abuso por IP sin Redis.
 */
const build = (
  windowMs: number,
  limit: number,
  skip?: (req: Request) => boolean
) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: (req) => process.env.NODE_ENV === "test" || (skip?.(req) ?? false),
    handler: (_req, res) => {
      res.status(429).json(fail(MESSAGE, MESSAGE, 429));
    },
  });

/**
 * Lecturas públicas que la web pide desde servidor (pocas IP compartidas):
 * quedan fuera del límite global para no bloquear el renderizado de landings.
 */
const PUBLIC_READ_PREFIXES = ["/futbolines", "/ranking", "/user/count", "/health"];
const isPublicRead = (req: Request) =>
  req.method === "GET" &&
  PUBLIC_READ_PREFIXES.some((prefix) => req.path.startsWith(prefix));

/** 300 peticiones por minuto e IP para toda la API */
export const globalLimiter = build(60 * 1000, 300, isPublicRead);

/** 10 peticiones cada 15 minutos e IP para login, registro y códigos */
export const authLimiter = build(15 * 60 * 1000, 10);

/** 30 peticiones por minuto e IP para el proxy de Google Maps (consume cuota de pago) */
export const mapsLimiter = build(60 * 1000, 30);
