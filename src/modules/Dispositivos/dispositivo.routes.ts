import { responseHandler } from "@/middleware";
import { requireAuth } from "@/middleware/auth";
import { validate } from "@/middleware/validate";
import { ok } from "@/utils/ApiResponse";
import { ValidatedRequest } from "@/utils/types";
import { Router } from "express";
import {
  EliminarDispositivoBody,
  eliminarDispositivoSchema,
  RegistrarDispositivoBody,
  registrarDispositivoSchema,
} from "futbol-in-core/schemas";
import { DispositivoService } from "./dispositivo.service";

const router = Router();

// Al iniciar sesión, al abrir la app y cuando el sistema renueva el token
router.put(
  "/dispositivos",
  requireAuth,
  validate(registrarDispositivoSchema),
  responseHandler(
    async (req: ValidatedRequest<any, RegistrarDispositivoBody>) => {
      await DispositivoService.registrar(req.user!.id, req.validated!);
      return ok(null, "Dispositivo registrado");
    }
  )
);

// Antes de cerrar sesión
router.delete(
  "/dispositivos",
  requireAuth,
  validate(eliminarDispositivoSchema),
  responseHandler(
    async (req: ValidatedRequest<any, EliminarDispositivoBody>) => {
      await DispositivoService.eliminar(req.user!.id, req.validated!.token);
      return ok(null, "Dispositivo eliminado");
    }
  )
);

export default router;
