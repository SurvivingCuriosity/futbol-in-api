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
import { WebPushSender } from "@/infra/webpush.service";
import { z } from "zod";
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

/* —— Navegadores (notificaciones de la web) —— */

const suscripcionSchema = z.object({
  // Solo https: es a donde la API va a enviar los avisos
  endpoint: z.url({ protocol: /^https$/ }).max(2000),
  keys: z.object({ p256dh: z.string().min(1).max(300), auth: z.string().min(1).max(300) }),
});
const bajaWebSchema = z.object({ endpoint: z.string().min(1).max(2000) });

// Pública: el navegador la necesita para suscribirse. `clave: null` = la web no envía avisos.
router.get(
  "/dispositivos/web/clave",
  responseHandler(async () => ok({ clave: WebPushSender.clavePublica() }, "Clave de notificaciones"))
);

// Al activar los avisos en un navegador y cada vez que se abre la web con ellos activados
router.put(
  "/dispositivos/web",
  requireAuth,
  validate(suscripcionSchema),
  responseHandler(async (req: ValidatedRequest<any, z.infer<typeof suscripcionSchema>>) => {
    await DispositivoService.registrarWeb(req.user!.id, req.validated!);
    return ok(null, "Navegador registrado");
  })
);

// Al desactivarlos o cerrar sesión
router.delete(
  "/dispositivos/web",
  requireAuth,
  validate(bajaWebSchema),
  responseHandler(async (req: ValidatedRequest<any, z.infer<typeof bajaWebSchema>>) => {
    await DispositivoService.eliminarWeb(req.user!.id, req.validated!.endpoint);
    return ok(null, "Navegador eliminado");
  })
);

export default router;
