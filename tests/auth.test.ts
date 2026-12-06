import { UserModel } from "@/modules/User/user.model";
import { UserStatus } from "futbol-in-core/enum";
import { describe, expect, it } from "vitest";
import { api, crearUsuarioVerificado, ultimoCodigo } from "./helpers";

describe("registro y verificación de email", () => {
  it("registra, verifica con el código enviado y deja al usuario activo", async () => {
    const { user } = await crearUsuarioVerificado();

    expect(user.status).toBe(UserStatus.DONE);
    const enDb = await UserModel.findOne({ email: "fer@example.com" });
    expect(enDb?.status).toBe(UserStatus.DONE);
    expect(enDb?.verificationCode).toBeUndefined();
  });

  it("rechaza un código incorrecto", async () => {
    await api()
      .post("/auth/register")
      .send({ email: "a@example.com", username: "ana", password: "secreta123" });

    const res = await api()
      .post("/auth/verify-email")
      .send({ email: "a@example.com", code: "000000" === ultimoCodigo() ? "111111" : "000000" });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it("no permite registrar un email ya existente", async () => {
    await crearUsuarioVerificado();

    const res = await api()
      .post("/auth/register")
      .send({ email: "FER@example.com", username: "otro", password: "secreta123" });

    expect(res.status).toBe(409);
  });

  it("no permite un nombre de usuario que solo difiere en mayúsculas", async () => {
    // Usuario antiguo guardado con mayúsculas (antes no se normalizaba al editar)
    await UserModel.create({
      email: "viejo@example.com",
      name: "Fernando",
      provider: "credentials",
      status: UserStatus.DONE,
    });

    const res = await api()
      .post("/auth/register")
      .send({ email: "nuevo@example.com", username: "fernando", password: "secreta123" });

    expect(res.status).toBe(409);
  });
});

describe("índices únicos de usuarios", () => {
  it("la base de datos rechaza emails duplicados aunque falle la comprobación previa", async () => {
    await UserModel.create({ email: "dup@example.com", provider: "google" });

    await expect(
      UserModel.create({ email: "dup@example.com", provider: "google" })
    ).rejects.toMatchObject({ code: 11000 });
  });

  it("permite varias cuentas de Google sin nombre todavía", async () => {
    await UserModel.create({ email: "g1@example.com", provider: "google" });
    await expect(
      UserModel.create({ email: "g2@example.com", provider: "google" })
    ).resolves.toBeDefined();
  });
});
