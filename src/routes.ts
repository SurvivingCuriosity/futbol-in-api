import { Router } from "express";
import healthRouter from "./modules/_Health/health.routes";
import authRouter from "./modules/Auth/auth.routes";
import futbolinesRoutes from "./modules/Futbolines/futbolin.routes";
import mapRoutes from "./modules/Maps/maps.routes";
import rankingRoutes from "./modules/Ranking/ranking.routes";
import userRoutes from "./modules/User/user.routes";
import incidenciasRoutes from "./modules/Incidencias/incidencia.routes";
import zonaRoutes from "./modules/Zona/zona.routes";
import dispositivosRoutes from "./modules/Dispositivos/dispositivo.routes";
import partidasRoutes from "./modules/Partidas/partida.routes";
import moderacionRoutes from "./modules/Moderacion/moderacion.routes";
import equiposRoutes from "./modules/Equipos/equipo.routes";
import torneosRoutes from "./modules/Torneos/torneo.routes";
import internalRoutes from "./modules/_Internal/internal.routes";

const router = Router();

router.use("/", healthRouter);
router.use("/", authRouter);
router.use("/", futbolinesRoutes);
router.use("/", mapRoutes);
router.use("/", rankingRoutes);
router.use("/", userRoutes);
router.use("/", incidenciasRoutes);
router.use("/", zonaRoutes);
router.use("/", dispositivosRoutes);
router.use("/", partidasRoutes);
router.use("/", moderacionRoutes);
router.use("/", equiposRoutes);
router.use("/", torneosRoutes);
router.use("/", internalRoutes);

export default router;
