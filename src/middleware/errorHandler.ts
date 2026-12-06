import { Request, Response, NextFunction } from "express";
import { ApiError } from "@/utils/ApiError";
import { fail } from "@/utils/ApiResponse";

const INTERNAL_MESSAGE = "Error interno del servidor";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

/** Traduce errores conocidos de librerías a un ApiError; el resto es un 500 genérico. */
const toApiError = (err: unknown): ApiError => {
  if (err instanceof ApiError) return err;

  if (isRecord(err)) {
    // Índice único de MongoDB violado
    if (err.code === 11000) {
      return new ApiError(409, "Ya existe un registro con esos datos");
    }

    // Subida de archivos (multer)
    if (err.name === "MulterError") {
      return err.code === "LIMIT_FILE_SIZE"
        ? new ApiError(413, "El archivo supera el tamaño máximo permitido")
        : new ApiError(400, "Archivo no válido");
    }

    // Errores HTTP de cliente lanzados por express/body-parser (JSON mal formado, etc.)
    const status = err.status ?? err.statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return new ApiError(status, "Petición no válida");
    }
  }

  // Nunca devolvemos el detalle interno al cliente: solo queda en los logs.
  console.error("[errorHandler] Error no controlado:", err);
  return new ApiError(500, INTERNAL_MESSAGE);
};

export const errorHandler = (
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
) => {
  const apiErr = toApiError(err);
  res
    .status(apiErr.statusCode)
    .json(
      fail(apiErr.payload ?? apiErr.message, apiErr.message, apiErr.statusCode)
    );
};
