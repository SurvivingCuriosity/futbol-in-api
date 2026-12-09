import { FutbolinModel } from "@/modules/Futbolines/futbolin.model";
import { describe, expect, it } from "vitest";
import { api, createSpot } from "./helpers";

const total = async (query: string) => {
  const res = await api().get(`/ranking${query}`);
  expect(res.status).toBe(200);
  return (res.body.data as { spotsCreados: number }[]).reduce(
    (n, u) => n + u.spotsCreados,
    0
  );
};

describe("GET /ranking?periodo=mes", () => {
  it("cuenta solo los futbolines del mes en curso", async () => {
    await createSpot();
    const viejo = await createSpot();
    // Se salta los timestamps de mongoose
    await FutbolinModel.collection.updateOne(
      { _id: viejo._id },
      { $set: { createdAt: new Date(Date.now() - 62 * 24 * 3600 * 1000) } }
    );

    expect(await total("")).toBe(2);
    expect(await total("?periodo=mes")).toBe(1);
  });

  it("rechaza un periodo desconocido", async () => {
    const res = await api().get("/ranking?periodo=semana");
    expect(res.status).toBe(400);
  });
});
