import { responseHandler } from "@/middleware";
import { requireActiveUser, requireAuth } from "@/middleware/auth";
import { validate } from "@/middleware/validate";
import { validateQuery } from "@/middleware/validateQuery";
import { Router } from "express";
import { setZonaSchema, zonaPreviewQuerySchema } from "futbol-in-core/schemas";
import { ZonaController } from "./zona.controller";

const router = Router();

router.get(
  "/zona/preview",
  requireAuth,
  validateQuery(zonaPreviewQuerySchema),
  responseHandler(ZonaController.preview)
);

router.put(
  "/user/zona",
  requireAuth,
  requireActiveUser,
  validate(setZonaSchema),
  responseHandler(ZonaController.setZona)
);

// Borrar la zona no exige cuenta activa: es un derecho del usuario sobre sus datos
router.delete(
  "/user/zona",
  requireAuth,
  responseHandler(ZonaController.deleteZona)
);

export default router;
