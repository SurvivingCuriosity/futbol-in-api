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
// "/torneos": durante un torneo cada móvil pregunta cada 5 s si ha cambiado algo, y todo el bar sale por la misma IP
// (su wifi): con el límite global, a partir de unos 25 móviles se quedaban todos bloqueados, organizador incluido.
const PUBLIC_READ_PREFIXES = ["/futbolines", "/ranking", "/user/count", "/health", "/torneos"];
const isPublicRead = (req: Request) =>
  req.method === "GET" &&
  PUBLIC_READ_PREFIXES.some((prefix) => req.path.startsWith(prefix));

/** 300 peticiones por minuto e IP para toda la API */
export const globalLimiter = build(60 * 1000, 300, isPublicRead);

/** 10 peticiones cada 15 minutos e IP para login, registro y códigos */
export const authLimiter = build(15 * 60 * 1000, 10);

/**
 * 5 claves equivocadas (contraseña o código de un torneo) cada 15 minutos por cuenta y torneo:
 * una contraseña corta no se saca probando. Los intentos que aciertan no cuentan.
 * También en memoria y por instancia, como los demás.
 */
export const claveTorneoLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `${req.params.id}:${req.user?.id}`,
  skipSuccessfulRequests: true,
  // Clave equivocada: 403 al apuntarse, 404 con el código de una plaza
  requestWasSuccessful: (_req, res) => ![403, 404].includes(res.statusCode),
  handler: (_req, res) => {
    const mensaje = "Demasiados intentos. Inténtalo de nuevo en unos minutos.";
    res.status(429).json(fail(mensaje, mensaje, 429));
  },
});

/** 30 peticiones por minuto e IP para el proxy de Google Maps (consume cuota de pago) */
export const mapsLimiter = build(60 * 1000, 30);
