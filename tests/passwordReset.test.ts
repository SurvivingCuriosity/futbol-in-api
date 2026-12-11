import { sendResetEmail } from "@/infra/mailservice";
import { UserModel } from "@/modules/User/user.model";
import { UserStatus } from "futbol-in-core/enum";
import { describe, expect, it, vi } from "vitest";
import { api, createVerifiedUser, lastResetCode } from "./helpers";

const EMAIL = "fer@example.com";
const pedir = (email = EMAIL) => api().post("/auth/forgot-password").send({ email });
const cambiar = (code: string, password = "nueva12345", email = EMAIL) =>
  api().post("/auth/reset-password").send({ email, code, password });
const entrar = (password: string) =>
  api().post("/auth/login").send({ email: EMAIL, password });
const otroCodigo = (code: string) => (code === "000000" ? "111111" : "000000");

describe("recuperar contraseña", () => {
  it("historia completa: pide el código, cambia la contraseña y entra con la nueva", async () => {
    const { password } = await createVerifiedUser();

    expect((await pedir()).status).toBe(200);
    expect((await cambiar(lastResetCode())).status).toBe(200);

    expect((await entrar(password)).status).toBe(401);
    expect((await entrar("nueva12345")).status).toBe(200);
    const enDb = await UserModel.findOne({ email: EMAIL });
    expect(enDb?.resetCode).toBeUndefined();
  });

  it("responde igual y no envía nada si el correo no existe o es de Google", async () => {
    await UserModel.create({ email: "g@example.com", provider: "google" });
    vi.mocked(sendResetEmail).mockClear();

    const noExiste = await pedir("nadie@example.com");
    const google = await pedir("g@example.com");

    expect(noExiste.status).toBe(200);
    expect(google.body).toEqual(noExiste.body);
    expect(sendResetEmail).not.toHaveBeenCalled();
  });

  it("no envía un segundo correo si se acaba de enviar uno", async () => {
    await createVerifiedUser();
    vi.mocked(sendResetEmail).mockClear();

    await pedir();
    await pedir();

    expect(sendResetEmail).toHaveBeenCalledTimes(1);
  });

  it("un código solo sirve una vez", async () => {
    await createVerifiedUser();
    await pedir();
    const code = lastResetCode();

    expect((await cambiar(code)).status).toBe(200);
    expect((await cambiar(code, "otra123456")).status).toBe(400);
  });

  it("rechaza un código caducado", async () => {
    await createVerifiedUser();
    await pedir();
    await UserModel.updateOne({ email: EMAIL }, { resetCodeExpires: new Date(Date.now() - 1000) });

    expect((await cambiar(lastResetCode())).status).toBe(400);
  });

  it("anula el código tras 5 intentos fallidos, aunque después llegue el bueno", async () => {
    const { password } = await createVerifiedUser();
    await pedir();
    const code = lastResetCode();

    for (let i = 0; i < 5; i++) expect((await cambiar(otroCodigo(code))).status).toBe(400);

    expect((await cambiar(code)).status).toBe(400);
    expect((await entrar(password)).status).toBe(200);
  });

  it("rechaza una contraseña nueva demasiado corta", async () => {
    await createVerifiedUser();
    await pedir();

    expect((await cambiar(lastResetCode(), "123")).status).toBe(400);
  });

  it("cierra las sesiones abiertas antes del cambio", async () => {
    const { token } = await createVerifiedUser();
    const conToken = (t: string) => api().get("/user/me").set("Authorization", `Bearer ${t}`);
    expect((await conToken(token)).status).toBe(200);

    // El token lleva la hora al segundo: el cambio debe caer en un segundo posterior
    await new Promise((r) => setTimeout(r, 1100));
    await pedir();
    await cambiar(lastResetCode());

    expect((await conToken(token)).status).toBe(401);
    const nuevo = (await entrar("nueva12345")).body.data.token;
    expect((await conToken(nuevo)).status).toBe(200);
  });

  it("deja verificado el correo de una cuenta que aún no lo estaba", async () => {
    await api()
      .post("/auth/register")
      .send({ email: EMAIL, username: "fer", password: "secreta123" });

    await pedir();
    await cambiar(lastResetCode());

    const enDb = await UserModel.findOne({ email: EMAIL });
    expect(enDb?.status).toBe(UserStatus.DONE);
  });
});
