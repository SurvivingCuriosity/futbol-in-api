import { responseHandler } from "@/middleware";
import { requireActiveUser, requireAuth } from "@/middleware/auth";
import { uploadSingleImage } from "@/middleware/upload";
import { validate } from "@/middleware/validate";
import { validateParams } from "@/middleware/validateParam";
import { validateQuery } from "@/middleware/validateQuery";
import { Router } from "express";
import { EquipoController } from "./equipo.controller";
import {
  crearEquipoSchema,
  editarEquipoSchema,
  buscarJugadoresQuerySchema,
  equipoIdParamsSchema,
  invitarSchema,
  invitacionParamsSchema,
  unirseEquipoSchema,
} from "./equipo.schemas";

const router = Router();

// Todo lo de equipos exige cuenta con email verificado y no suspendida.
const activo = [requireAuth, requireActiveUser];
const conId = [...activo, validateParams(equipoIdParamsSchema)];

router.get("/equipos", ...activo, responseHandler(EquipoController.listar));
router.post(
  "/equipos",
  ...activo,
  validate(crearEquipoSchema),
  responseHandler(EquipoController.crear)
);
// Antes de "/equipos/:id" para que "unirse" no se tome por un identificador
router.post(
  "/equipos/unirse",
  ...activo,
  validate(unirseEquipoSchema),
  responseHandler(EquipoController.unirse)
);

// Antes de "/equipos/:id" para que "jugadores" no se tome por un identificador
router.get(
  "/equipos/buscar",
  ...activo,
  validateQuery(buscarJugadoresQuerySchema),
  responseHandler(EquipoController.buscar)
);
router.get(
  "/equipos/jugadores",
  ...activo,
  validateQuery(buscarJugadoresQuerySchema),
  responseHandler(EquipoController.buscarJugadores)
);
router.get(
  "/equipos/invitacion/:token",
  ...activo,
  validateParams(invitacionParamsSchema),
  responseHandler(EquipoController.invitacion)
);

router.get("/equipos/:id", ...conId, responseHandler(EquipoController.detalle));
router.patch(
  "/equipos/:id",
  ...conId,
  validate(editarEquipoSchema),
  responseHandler(EquipoController.editar)
);
router.delete("/equipos/:id", ...conId, responseHandler(EquipoController.disolver));
router.post(
  "/equipos/:id/invitar",
  ...conId,
  validate(invitarSchema),
  responseHandler(EquipoController.invitar)
);
router.post("/equipos/:id/aceptar", ...conId, responseHandler(EquipoController.aceptar));
router.post("/equipos/:id/rechazar", ...conId, responseHandler(EquipoController.rechazar));
router.put(
  "/equipos/:id/foto",
  ...conId,
  uploadSingleImage,
  responseHandler(EquipoController.cambiarFoto)
);

export default router;
