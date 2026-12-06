import { DispositivoModel } from "@/modules/Dispositivos/dispositivo.model";
import { describe, expect, it } from "vitest";
import { api, bearer, createVerifiedUser } from "./helpers";

const TOKEN_PUSH = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
const registrar = (token: string, pushToken = TOKEN_PUSH) =>
  api()
    .put("/dispositivos")
    .set(bearer(token))
    .send({ token: pushToken, plataforma: "android", appVersion: "1.0.0" });

describe("dispositivos", () => {
  it("exige autenticación", async () => {
    const res = await api().put("/dispositivos").send({ token: TOKEN_PUSH, plataforma: "ios" });
    expect(res.status).toBe(401);
  });

  it("registrar dos veces el mismo token no duplica el dispositivo", async () => {
    const { token } = await createVerifiedUser();

    expect((await registrar(token)).status).toBe(200);
    expect((await registrar(token)).status).toBe(200);

    expect(await DispositivoModel.countDocuments()).toBe(1);
  });

  it("si otra cuenta inicia sesión en el mismo móvil, el dispositivo pasa a ser suyo", async () => {
    const ana = await createVerifiedUser({ email: "ana@example.com", username: "ana" });
    const fer = await createVerifiedUser();

    await registrar(ana.token);
    await registrar(fer.token);

    const docs = await DispositivoModel.find().lean();
    expect(docs).toHaveLength(1);
    expect(String(docs[0].userId)).toBe(fer.user.id);
  });

  it("al cerrar sesión se elimina el dispositivo", async () => {
    const { token } = await createVerifiedUser();
    await registrar(token);

    const res = await api().delete("/dispositivos").set(bearer(token)).send({ token: TOKEN_PUSH });

    expect(res.status).toBe(200);
    expect(await DispositivoModel.countDocuments()).toBe(0);
  });

  it("un usuario no puede eliminar el dispositivo de otro", async () => {
    const ana = await createVerifiedUser({ email: "ana@example.com", username: "ana" });
    const fer = await createVerifiedUser();
    await registrar(ana.token);

    await api().delete("/dispositivos").set(bearer(fer.token)).send({ token: TOKEN_PUSH });

    expect(await DispositivoModel.countDocuments()).toBe(1);
  });

  it("rechaza una plataforma desconocida", async () => {
    const { token } = await createVerifiedUser();
    const res = await api()
      .put("/dispositivos")
      .set(bearer(token))
      .send({ token: TOKEN_PUSH, plataforma: "windows" });
    expect(res.status).toBe(400);
  });
});
