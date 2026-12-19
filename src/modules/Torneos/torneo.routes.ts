import { responseHandler } from "@/middleware";
import { claveTorneoLimiter } from "@/middleware/rateLimit";
import { requireActiveUser, requireAuth } from "@/middleware/auth";
import { uploadSingleImage } from "@/middleware/upload";
import { validate } from "@/middleware/validate";
import { validateParams } from "@/middleware/validateParam";
import { validateQuery } from "@/middleware/validateQuery";
import { NextFunction, Request, Response, Router } from "express";
import { TorneoController as C } from "./torneo.controller";
import {
  apuntarseSchema,
  categoriaBodySchema,
  sortearSchema,
  codigoPlazaParamsSchema,
  colaboradorParamsSchema,
  cuentaPlazaSchema,
  plazaParamsSchema,
  colaboradorSchema,
  crearTorneoSchema,
  cabezasSchema,
  editarParejaSchema,
  editarTorneoSchema,
  listarQuerySchema,
  trayectoriaQuerySchema,
  mesaSchema,
  noPresentadoSchema,
  parejaEquipoSchema,
  parejaManualSchema,
  parejaParamsSchema,
  partidoParamsSchema,
  resultadoSchema,
  torneoParamsSchema,
  verQuerySchema,
} from "./torneo.schemas";

const router = Router();

const activo = [requireAuth, requireActiveUser];
const torneo = [...activo, validateParams(torneoParamsSchema)];
const pareja = [...activo, validateParams(parejaParamsSchema)];
const partido = [...activo, validateParams(partidoParamsSchema)];

/**
 * Seguir un torneo no exige cuenta. Si la petición trae sesión se identifica al
 * usuario (para saber su rol y su pareja); una sesión inválida sí es un error.
 */
const sesionOpcional = async (req: Request, res: Response, next: NextFunction) => {
  if (!req.headers.authorization) return next();
  await requireAuth(req, res, () => {});
  await requireActiveUser(req, res, next);
};
const lectura = [sesionOpcional, validateParams(torneoParamsSchema), validateQuery(verQuerySchema)];

/* —— Torneo —— */
router.post("/torneos", ...activo, validate(crearTorneoSchema), responseHandler(C.crear));
router.get("/torneos", validateQuery(listarQuerySchema), responseHandler(C.publicos));
// Antes de "/torneos/:id" para que "mios" no se tome por un identificador
router.get("/torneos/mios", ...activo, responseHandler(C.mios));
router.get("/torneos/permisos", ...activo, responseHandler(C.permisos));
router.get("/torneos/avisos", ...activo, responseHandler(C.avisos));
router.get("/torneos/trayectoria", ...activo, validateQuery(trayectoriaQuerySchema), responseHandler(C.trayectoria));
router.get("/torneos/:id", ...lectura, responseHandler(C.ver));
router.get("/torneos/:id/version", ...lectura, responseHandler(C.version));
router.patch("/torneos/:id", ...torneo, validate(editarTorneoSchema), responseHandler(C.editar));
router.delete("/torneos/:id", ...torneo, responseHandler(C.borrar));
router.get("/torneos/:id/historial", ...torneo, responseHandler(C.historial));

router.put("/torneos/:id/cartel", ...torneo, uploadSingleImage, responseHandler(C.cambiarCartel));

/* —— Fases —— */
const categoria = validate(categoriaBodySchema);
router.post("/torneos/:id/sortear", ...torneo, validate(sortearSchema), responseHandler(C.sortear));
router.post("/torneos/:id/deshacer-sorteo", ...torneo, categoria, responseHandler(C.deshacerSorteo));
router.post("/torneos/:id/cuadro", ...torneo, categoria, responseHandler(C.abrirCuadro));

router.post("/torneos/:id/inscripcion/codigo", ...torneo, responseHandler(C.regenerarCodigo));

/* —— Parejas —— */
router.post("/torneos/:id/parejas", ...torneo, claveTorneoLimiter, validate(apuntarseSchema), responseHandler(C.apuntarse));
router.post("/torneos/:id/parejas/equipo", ...torneo, validate(parejaEquipoSchema), responseHandler(C.altaEquipo));
router.post(
  "/torneos/:id/parejas/manual",
  ...torneo,
  validate(parejaManualSchema),
  responseHandler(C.altaManual)
);
router.patch(
  "/torneos/:id/parejas/:parejaId",
  ...pareja,
  validate(editarParejaSchema),
  responseHandler(C.editarPareja)
);
router.delete("/torneos/:id/parejas/:parejaId", ...pareja, responseHandler(C.quitarPareja));
router.post("/torneos/:id/parejas/:parejaId/aceptar", ...pareja, responseHandler(C.aceptarPareja));

/* —— Plazas sin cuenta —— */
const plaza = [...activo, validateParams(plazaParamsSchema)];
const codigoPlaza = [...activo, validateParams(codigoPlazaParamsSchema)];
const rutaPlaza = "/torneos/:id/parejas/:parejaId/plazas/:plaza";
router.post(`${rutaPlaza}/codigo`, ...plaza, responseHandler(C.codigoPlaza));
router.put(`${rutaPlaza}/cuenta`, ...plaza, validate(cuentaPlazaSchema), responseHandler(C.asignarPlaza));
router.delete(`${rutaPlaza}/cuenta`, ...plaza, responseHandler(C.liberarPlaza));
router.get("/torneos/:id/plazas/:codigo", ...codigoPlaza, responseHandler(C.verPlaza));
router.post("/torneos/:id/plazas/:codigo/reclamar", ...codigoPlaza, claveTorneoLimiter, responseHandler(C.reclamarPlaza));
router.put("/torneos/:id/cabezas-de-serie", ...torneo, validate(cabezasSchema), responseHandler(C.ponerCabezas));

/* —— Partidos —— */
const rutaPartido = "/torneos/:id/partidos/:partidoId";
router.post(`${rutaPartido}/resultado`, ...partido, validate(resultadoSchema), responseHandler(C.resultado));
router.post(`${rutaPartido}/confirmar`, ...partido, responseHandler(C.confirmar));
router.post(`${rutaPartido}/rechazar`, ...partido, responseHandler(C.rechazar));
router.post(
  `${rutaPartido}/no-presentado`,
  ...partido,
  validate(noPresentadoSchema),
  responseHandler(C.noPresentado)
);
router.post(`${rutaPartido}/empezar`, ...partido, responseHandler(C.empezar));
router.post(`${rutaPartido}/mesa`, ...partido, validate(mesaSchema), responseHandler(C.mesa));

/* —— Colaboradores —— */
router.post(
  "/torneos/:id/colaboradores",
  ...torneo,
  validate(colaboradorSchema),
  responseHandler(C.agregarColaborador)
);
router.delete(
  "/torneos/:id/colaboradores/:userId",
  ...activo,
  validateParams(colaboradorParamsSchema),
  responseHandler(C.quitarColaborador)
);

export default router;
