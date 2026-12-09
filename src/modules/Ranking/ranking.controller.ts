import { ok } from "@/utils/ApiResponse";
import { ValidatedRequest } from "@/utils/types";
import { RankingQuery } from "futbol-in-core/schemas";
import { RankingFiltros, RankingService } from "./ranking.service";

export const RankingController = {
  getRanking: async (req: ValidatedRequest<any, any, RankingQuery & RankingFiltros>) => {
    const { limit, periodo } = req.validatedQuery;
    const data = await RankingService.getRanking(limit, { periodo });
    return ok(data, "Ranking calculado");
  },
};
