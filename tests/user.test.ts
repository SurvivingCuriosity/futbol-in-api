import { UserModel } from "@/modules/User/user.model";
import { UserStatus } from "futbol-in-core/enum";
import { describe, expect, it } from "vitest";
import { api, bearer, crearUsuarioVerificado, ultimoCodigo } from "./helpers";

describe("GET /user/me", () => {
  it("exige autenticación", async () => {
    const res = await api().get("/user/me");
    expect(res.status).toBe(401);
  });

  it("devuelve los datos propios, incluido el email", async () => {
    const { token } = await crearUsuarioVerificado();

    const res = await api().get("/user/me").set(bearer(token));

    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe("fer@example.com");
    expect(res.body.data.user.name).toBe("fer");
  });
});

describe("PATCH /user/cambiar-email", () => {
  const cambiar = (token: string, body: Record<string, string>) =>
    api().patch("/user/cambiar-email").set(bearer(token)).send(body);

  it("el código enviado al nuevo email permite verificarlo y volver a estar activo", async () => {
    const { token, password } = await crearUsuarioVerificado();

    const res = await cambiar(token, {
      currentPassword: password,
      currentEmail: "fer@example.com",
      nuevoEmail: "Nuevo@Example.com",
      confirmNuevoEmail: "Nuevo@Example.com",
    });
    expect(res.status).toBe(200);

    const pendiente = await UserModel.findOne({ email: "nuevo@example.com" });
    expect(pendiente?.status).toBe(UserStatus.MUST_CONFIRM_EMAIL);
    // El código nunca se guarda en claro
    expect(pendiente?.verificationCode).toBeDefined();
    expect(pendiente?.verificationCode).not.toBe(ultimoCodigo());

    const verificacion = await api()
      .post("/auth/verify-email")
      .send({ email: "nuevo@example.com", code: ultimoCodigo() });

    expect(verificacion.status).toBe(200);
    expect(verificacion.body.data.user.status).toBe(UserStatus.DONE);
    expect(verificacion.body.data.user.email).toBe("nuevo@example.com");
  });

  it("rechaza el cambio a un email que ya usa otra cuenta", async () => {
    await crearUsuarioVerificado({ email: "otra@example.com", username: "otra" });
    const { token, password } = await crearUsuarioVerificado();

    const res = await cambiar(token, {
      currentPassword: password,
      currentEmail: "fer@example.com",
      nuevoEmail: "otra@example.com",
      confirmNuevoEmail: "otra@example.com",
    });

    expect(res.status).toBe(409);
  });

  it("rechaza una contraseña actual incorrecta", async () => {
    const { token } = await crearUsuarioVerificado();

    const res = await cambiar(token, {
      currentPassword: "incorrecta",
      currentEmail: "fer@example.com",
      nuevoEmail: "nuevo@example.com",
      confirmNuevoEmail: "nuevo@example.com",
    });

    expect(res.status).toBe(401);
  });
});

describe("PATCH /user/editar", () => {
  it("no permite tomar el nombre de otro usuario cambiando mayúsculas", async () => {
    await crearUsuarioVerificado({ email: "otra@example.com", username: "lucia" });
    const { token } = await crearUsuarioVerificado();

    const res = await api()
      .patch("/user/editar")
      .set(bearer(token))
      .send({ name: "Lucia" });

    expect(res.status).toBe(409);
  });
});
