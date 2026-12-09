import { responseHandler } from "@/middleware";
import { validateQuery } from "@/middleware/validateQuery";
import { Router } from "express";
import { rankingQuerySchema } from "futbol-in-core/schemas";
import { z } from "zod";
import { RankingController } from './ranking.controller';

const router = Router();

router.get(
  "/ranking",
  // Los filtros se añaden aquí para no publicar una versión de futbol-in-core
  validateQuery(
    rankingQuerySchema.extend({ periodo: z.enum(["mes"]).optional() })
  ),
  responseHandler(RankingController.getRanking)
);

export default router;
