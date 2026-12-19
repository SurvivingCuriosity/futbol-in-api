import { WebPushSender } from "@/infra/webpush.service";
import { DispositivoModel, SuscripcionWebModel } from "@/modules/Dispositivos/dispositivo.model";
import { NotificacionService } from "@/modules/Notificaciones/notificacion.service";
import { TipoNotificacion } from "futbol-in-core/enum";
import { describe, expect, it, vi } from "vitest";
import { api, bearer, createVerifiedUser } from "./helpers";

const TOKEN_PUSH = "token-de-prueba-aaaaaaaaaaaaaaaaaaaaaa";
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

  describe("navegadores (avisos de la web)", () => {
    const SUS = { endpoint: "https://push.example.com/abc", keys: { p256dh: "clave", auth: "secreto" } };
    const activar = (token: string) => api().put("/dispositivos/web").set(bearer(token)).send(SUS);

    it("da la clave pública sin pedir sesión", async () => {
      const res = await api().get("/dispositivos/web/clave");
      expect(res.body.data).toEqual({ clave: "clave-publica-de-prueba" });
    });

    it("activar exige sesión y una dirección https", async () => {
      const { token } = await createVerifiedUser();
      expect((await api().put("/dispositivos/web").send(SUS)).status).toBe(401);
      expect((await api().put("/dispositivos/web").set(bearer(token)).send({ ...SUS, endpoint: "http://interno:8080/x" })).status).toBe(400);
      expect(await SuscripcionWebModel.countDocuments()).toBe(0);
    });

    it("el mismo navegador no se duplica y pasa a la cuenta que entra en él", async () => {
      const ana = await createVerifiedUser({ email: "ana@example.com", username: "ana" });
      const fer = await createVerifiedUser();
      expect((await activar(ana.token)).status).toBe(200);
      await activar(ana.token);
      await activar(fer.token);
      const docs = await SuscripcionWebModel.find().lean();
      expect(docs).toHaveLength(1);
      expect(String(docs[0].userId)).toBe(fer.user.id);
    });

    it("desactivar borra la suscripción, pero solo la propia", async () => {
      const ana = await createVerifiedUser({ email: "ana@example.com", username: "ana" });
      const fer = await createVerifiedUser();
      await activar(ana.token);
      await api().delete("/dispositivos/web").set(bearer(fer.token)).send({ endpoint: SUS.endpoint });
      expect(await SuscripcionWebModel.countDocuments()).toBe(1);
      await api().delete("/dispositivos/web").set(bearer(ana.token)).send({ endpoint: SUS.endpoint });
      expect(await SuscripcionWebModel.countDocuments()).toBe(0);
    });

    it("un aviso de torneo o de equipo llega al navegador con la pantalla de la web; uno de partida, no", async () => {
      const { user, token } = await createVerifiedUser();
      await activar(token);
      const enviado = vi.mocked(WebPushSender.send);
      enviado.mockClear();

      await NotificacionService.enviar([user.id], { tipo: TipoNotificacion.TORNEO_TE_TOCA, title: "Te toca", body: "Mesa 1", torneoId: "t1", partidoId: "p1" });
      await NotificacionService.enviar([user.id], { tipo: TipoNotificacion.EQUIPO_INVITACION, title: "Te invitan", body: "Los Zurdos", equipoId: "e1" });
      await NotificacionService.enviar([user.id], { tipo: TipoNotificacion.PARTIDA_CANCELADA, title: "Cancelada", body: "", partidaId: "x1" });

      expect(enviado.mock.calls.map(([sus, aviso]) => [sus.map((s) => s.endpoint), aviso.url, aviso.title])).toEqual([
        [[SUS.endpoint], "/app/torneos/t1", "Te toca"],
        [[SUS.endpoint], "/app/equipos", "Te invitan"],
      ]);
    });

    it("una suscripción que el navegador ya no tiene se da de baja", async () => {
      const { user, token } = await createVerifiedUser();
      await activar(token);
      vi.mocked(WebPushSender.send).mockResolvedValueOnce([{ endpoint: SUS.endpoint, ok: false, caducada: true, error: "HTTP 410" }]);
      await NotificacionService.enviar([user.id], { tipo: TipoNotificacion.EQUIPO_INVITACION, title: "Te invitan", body: "", equipoId: "e1" });
      expect(await SuscripcionWebModel.countDocuments()).toBe(0);
    });
  });
});
