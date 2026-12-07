import { responseHandler } from "@/middleware";
import { requireActiveUser, requireAuth } from "@/middleware/auth";
import { validate } from "@/middleware/validate";
import { validateParams } from "@/middleware/validateParam";
import { validateQuery } from "@/middleware/validateQuery";
import { Router } from "express";
import {
  crearPartidaSchema,
  enviarMensajeSchema,
  expulsarParamsSchema,
  feedPartidasQuerySchema,
  mensajesQuerySchema,
  partidaIdParamsSchema,
} from "futbol-in-core/schemas";
import { PartidaController } from "./partida.controller";

const router = Router();

// Todo lo de partidas exige cuenta con email verificado y no suspendida.
const activo = [requireAuth, requireActiveUser];

router.get(
  "/partidas/config",
  requireAuth,
  responseHandler(PartidaController.config)
);

router.get(
  "/partidas",
  ...activo,
  validateQuery(feedPartidasQuerySchema),
  responseHandler(PartidaController.feed)
);

router.post(
  "/partidas",
  ...activo,
  validate(crearPartidaSchema),
  responseHandler(PartidaController.crear)
);

router.get(
  "/partidas/:id",
  ...activo,
  validateParams(partidaIdParamsSchema),
  responseHandler(PartidaController.detalle)
);

router.post(
  "/partidas/:id/apuntarse",
  ...activo,
  validateParams(partidaIdParamsSchema),
  responseHandler(PartidaController.apuntarse)
);

router.post(
  "/partidas/:id/salir",
  ...activo,
  validateParams(partidaIdParamsSchema),
  responseHandler(PartidaController.salir)
);

router.delete(
  "/partidas/:id/participantes/:userId",
  ...activo,
  validateParams(expulsarParamsSchema),
  responseHandler(PartidaController.expulsar)
);

router.post(
  "/partidas/:id/cancelar",
  ...activo,
  validateParams(partidaIdParamsSchema),
  responseHandler(PartidaController.cancelar)
);

/* —— Chat de la partida (solo participantes) —— */

router.get(
  "/partidas/:id/mensajes",
  ...activo,
  validateParams(partidaIdParamsSchema),
  validateQuery(mensajesQuerySchema),
  responseHandler(PartidaController.mensajes)
);

router.post(
  "/partidas/:id/mensajes",
  ...activo,
  validateParams(partidaIdParamsSchema),
  validate(enviarMensajeSchema),
  responseHandler(PartidaController.enviarMensaje)
);

export default router;
