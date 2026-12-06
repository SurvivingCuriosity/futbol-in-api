import { ok } from "@/utils/ApiResponse";
import { ValidatedRequest } from "@/utils/types";
import { SetZonaBody, ZonaPreviewQuery } from "futbol-in-core/schemas";
import { ZonaService } from "./zona.service";

export const ZonaController = {
  preview: async (req: ValidatedRequest<any, any, ZonaPreviewQuery>) => {
    const data = await ZonaService.preview(req.validatedQuery!);
    return ok(data, "Vista previa de la zona");
  },

  setZona: async (req: ValidatedRequest<any, SetZonaBody>) => {
    const data = await ZonaService.setZona(req.dbUser!, req.validated!);
    return ok(data, "Zona de juego guardada");
  },

  deleteZona: async (req: ValidatedRequest) => {
    await ZonaService.deleteZona(req.user!.id);
    return ok(null, "Zona de juego eliminada");
  },
};
