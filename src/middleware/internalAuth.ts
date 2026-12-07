import { verifyGoogleIdToken } from "@/infra/oidc.service";
import { ApiError } from "@/utils/ApiError";
import { NextFunction, Request, Response } from "express";

/**
 * Protege los endpoints internos que llama Cloud Scheduler. El servicio es
 * público en internet, así que la comprobación se hace aquí: la llamada debe
 * traer un token de identidad de Google emitido para esta API y por la cuenta
 * de servicio del programador. No hay ningún secreto compartido que rotar.
 *
 *   CRON_AUDIENCE         URL del servicio (la "audiencia" configurada en el job)
 *   CRON_SERVICE_ACCOUNT  email de la cuenta de servicio del job
 *
 * Si falta alguna de las dos variables, el endpoint queda cerrado.
 */
export const requireInternal = async (
  req: Request,
  _res: Response,
  next: NextFunction
) => {
  const audience = process.env.CRON_AUDIENCE;
  const serviceAccount = process.env.CRON_SERVICE_ACCOUNT;
  if (!audience || !serviceAccount) {
    console.error("[internal] Faltan CRON_AUDIENCE o CRON_SERVICE_ACCOUNT");
    throw new ApiError(403, "No autorizado");
  }

  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) throw new ApiError(401, "No autorizado");

  let identity: Awaited<ReturnType<typeof verifyGoogleIdToken>>;
  try {
    identity = await verifyGoogleIdToken(token, audience);
  } catch {
    throw new ApiError(403, "No autorizado");
  }

  if (!identity.emailVerified || identity.email !== serviceAccount) {
    throw new ApiError(403, "No autorizado");
  }
  next();
};
