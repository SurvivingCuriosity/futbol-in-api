import { responseHandler } from "@/middleware";
import { requireAdmin, requireAuth } from "@/middleware/auth";
import { validate } from "@/middleware/validate";
import { validateParams } from "@/middleware/validateParam";
import { Router } from "express";
import {
  crearIncidenciaSchema,
  resolverIncidenciaSchema,
  spotIdParamsSchema,
  spotIncidenciaParamsSchema,
} from "futbol-in-core/schemas";
import { IncidenciaController } from "./incidencia.controller";

const router = Router();

// Listar todas las incidencias abiertas (solo admin o god)
router.get(
  "/incidencias",
  requireAdmin,
  responseHandler(IncidenciaController.listarTodasAdmin)
);

// Crear incidencia en un spot (auth)
router.post(
  "/futbolines/:spotId/incidencias",
  requireAuth,
  validateParams(spotIdParamsSchema),
  validate(crearIncidenciaSchema),
  responseHandler(IncidenciaController.crear)
);

// Marcar resuelto / no resuelto (admin o god)
router.patch(
  "/futbolines/:spotId/incidencias/:id/resolver",
  requireAdmin,
  validateParams(spotIncidenciaParamsSchema),
  validate(resolverIncidenciaSchema),
  responseHandler((req) =>
    IncidenciaController.resolver(req.params.spotId, req.params.id, req as any)
  )
);

// Borrar incidencia (admin, god o creador)
router.delete(
  "/futbolines/:spotId/incidencias/:id",
  requireAuth,
  validateParams(spotIncidenciaParamsSchema),
  responseHandler((req) =>
    IncidenciaController.borrar(req.params.spotId, req.params.id, req as any)
  )
);

export default router;
