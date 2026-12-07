import { responseHandler } from "@/middleware";
import { requireInternal } from "@/middleware/internalAuth";
import { ok } from "@/utils/ApiResponse";
import { Router } from "express";
import { CronService } from "./cron.service";

const router = Router();

// Lo llama Cloud Scheduler cada 5 minutos. El resultado queda en los logs del job.
router.post(
  "/internal/cron/tick",
  requireInternal,
  responseHandler(async () => {
    const data = await CronService.tick();
    console.log("[cron] tick", JSON.stringify(data));
    return ok(data, "Tareas ejecutadas");
  })
);

export default router;
