import { ApiErrorPayload } from "./ApiResponse";

export class ApiError extends Error {
  constructor(
    public statusCode: number,
    public message: string,
    public payload?: ApiErrorPayload,
  ) {
    super(message);
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Error con un código estable en `error.code`, para que los clientes puedan
 * reaccionar sin depender del texto del mensaje (que es para mostrar al usuario).
 */
export const apiError = (statusCode: number, message: string, code: string) =>
  new ApiError(statusCode, message, { code });
