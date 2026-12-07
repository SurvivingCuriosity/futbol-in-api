import { responseHandler } from "@/middleware";
import {
  requireActiveUser,
  requireAdmin,
  requireAuth,
} from "@/middleware/auth";
import { validate } from "@/middleware/validate";
import { validateParams } from "@/middleware/validateParam";
import { validateQuery } from "@/middleware/validateQuery";
import { ok } from "@/utils/ApiResponse";
import { ValidatedRequest } from "@/utils/types";
import { Router } from "express";
import {
  AdminReportesQuery,
  adminReportesQuerySchema,
  CrearReporteBody,
  crearReporteSchema,
  ReporteIdParams,
  reporteIdParamsSchema,
  ResolverReporteBody,
  resolverReporteSchema,
  SuspenderUsuarioBody,
  suspenderUsuarioSchema,
  UserIdParams,
  userIdParamsSchema,
} from "futbol-in-core/schemas";
import { ModeracionService } from "./moderacion.service";

const router = Router();

/* —— Reportar —— */

router.post(
  "/reportes",
  requireAuth,
  requireActiveUser,
  validate(crearReporteSchema),
  responseHandler(async (req: ValidatedRequest<any, CrearReporteBody>) => {
    await ModeracionService.crearReporte(req.dbUser!, req.validated!);
    return ok(null, "Gracias. Revisaremos tu reporte.");
  })
);

/* —— Bloquear usuarios —— */

router.get(
  "/bloqueos",
  requireAuth,
  responseHandler(async (req: ValidatedRequest) => {
    const data = await ModeracionService.listarBloqueados(req.user!.id);
    return ok(data, "Usuarios bloqueados");
  })
);

router.post(
  "/bloqueos/:userId",
  requireAuth,
  validateParams(userIdParamsSchema),
  responseHandler(async (req: ValidatedRequest<UserIdParams>) => {
    await ModeracionService.bloquear(req.user!.id, req.validatedParams!.userId);
    return ok(null, "Usuario bloqueado");
  })
);

router.delete(
  "/bloqueos/:userId",
  requireAuth,
  validateParams(userIdParamsSchema),
  responseHandler(async (req: ValidatedRequest<UserIdParams>) => {
    await ModeracionService.desbloquear(
      req.user!.id,
      req.validatedParams!.userId
    );
    return ok(null, "Usuario desbloqueado");
  })
);

/* —— Administración —— */

router.get(
  "/admin/reportes",
  requireAdmin,
  validateQuery(adminReportesQuerySchema),
  responseHandler(
    async (req: ValidatedRequest<any, any, AdminReportesQuery>) => {
      const data = await ModeracionService.listarReportes(req.validatedQuery!);
      return ok(data, "Reportes");
    }
  )
);

router.patch(
  "/admin/reportes/:id",
  requireAdmin,
  validateParams(reporteIdParamsSchema),
  validate(resolverReporteSchema),
  responseHandler(
    async (req: ValidatedRequest<ReporteIdParams, ResolverReporteBody>) => {
      const data = await ModeracionService.resolverReporte(
        req.validatedParams!.id,
        req.validated!,
        { id: req.user!.id }
      );
      return ok(data, "Reporte resuelto");
    }
  )
);

router.post(
  "/admin/usuarios/:userId/suspension",
  requireAdmin,
  validateParams(userIdParamsSchema),
  validate(suspenderUsuarioSchema),
  responseHandler(
    async (req: ValidatedRequest<UserIdParams, SuspenderUsuarioBody>) => {
      await ModeracionService.suspender(
        req.validatedParams!.userId,
        req.validated!.motivo,
        { id: req.user!.id }
      );
      return ok(null, "Cuenta suspendida");
    }
  )
);

router.delete(
  "/admin/usuarios/:userId/suspension",
  requireAdmin,
  validateParams(userIdParamsSchema),
  responseHandler(async (req: ValidatedRequest<UserIdParams>) => {
    await ModeracionService.reactivar(req.validatedParams!.userId);
    return ok(null, "Cuenta reactivada");
  })
);

export default router;
