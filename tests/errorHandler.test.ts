import { errorHandler } from "@/middleware/errorHandler";
import { ApiError } from "@/utils/ApiError";
import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { api } from "./helpers";

const run = (err: unknown) => {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  errorHandler(err, {} as Request, res as unknown as Response, (() => {}) as NextFunction);
  return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
};

describe("errorHandler", () => {
  it("respeta el estado y mensaje de un ApiError", () => {
    const { status, body } = run(new ApiError(404, "Usuario no encontrado"));
    expect(status).toBe(404);
    expect(body.message).toBe("Usuario no encontrado");
  });

  it("no filtra el detalle de un error inesperado", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const { status, body } = run(new Error("connect ECONNREFUSED mongodb://interno:27017"));

    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("ECONNREFUSED");
    expect(body.message).toBe("Error interno del servidor");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("convierte una clave duplicada de MongoDB en 409", () => {
    const { status } = run({ code: 11000, message: "E11000 duplicate key" });
    expect(status).toBe(409);
  });

  it("responde 400 ante un JSON mal formado", async () => {
    const res = await api()
      .post("/auth/login")
      .set("Content-Type", "application/json")
      .send("{esto no es json");

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });
});
