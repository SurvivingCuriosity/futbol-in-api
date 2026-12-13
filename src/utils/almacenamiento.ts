import { apiError } from "./ApiError";

/**
 * Para el `.catch` de una subida al almacenamiento. Sus errores traen un estado
 * 4xx (credenciales caducadas, permisos) que no es culpa de quien sube la imagen:
 * sin esto saldrían como "Petición no válida" y sin rastro en el registro.
 */
export const falloAlmacenamiento = (err: unknown): never => {
  console.error("[almacenamiento] No se ha podido guardar el fichero:", err);
  throw apiError(503, "No se ha podido guardar la imagen. Inténtalo más tarde.", "ALMACENAMIENTO_NO_DISPONIBLE");
};
