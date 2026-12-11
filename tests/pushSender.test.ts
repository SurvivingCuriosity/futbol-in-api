import { CanalAndroid, PlataformaDispositivo, TipoNotificacion } from "futbol-in-core/enum";
import { describe, expect, it, vi } from "vitest";

vi.unmock("@/infra/push.service");
const sendEach = vi.fn();
vi.mock("firebase-admin/app", () => ({ getApps: () => [{}], initializeApp: vi.fn() }));
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ sendEach }) }));

const mensaje = (to: string, plataforma: PlataformaDispositivo) => ({
  to,
  plataforma,
  title: "Partida en Bar Manolo",
  body: "ana busca 1 jugador",
  data: { v: 1 as const, tipo: TipoNotificacion.PARTIDA_NUEVA_ZONA, partidaId: "p1", url: "/partida/p1" },
  channelId: CanalAndroid.PARTIDAS_ZONA,
  priority: "default" as const,
});

describe("PushSender", () => {
  it("envía a FCM con el canal y los datos como texto, y marca los tokens dados de baja", async () => {
    const { PushSender } = await import("@/infra/push.service");
    sendEach.mockResolvedValueOnce({
      responses: [
        { success: true },
        { success: false, error: { code: "messaging/registration-token-not-registered" } },
        { success: false, error: { code: "messaging/internal-error" } },
      ],
    });

    const res = await PushSender.send(
      ["a", "b", "c"].map((t) => mensaje(t, PlataformaDispositivo.ANDROID))
    );

    expect(sendEach.mock.calls[0][0][0]).toEqual({
      token: "a",
      notification: { title: "Partida en Bar Manolo", body: "ana busca 1 jugador" },
      data: { v: "1", tipo: "partida_nueva_zona", partidaId: "p1", url: "/partida/p1" },
      android: { priority: "normal", notification: { channelId: "partidas-zona", sound: "default" } },
    });
    expect(res).toEqual([
      { token: "a", ok: true },
      expect.objectContaining({ token: "b", ok: false, deviceNotRegistered: true }),
      expect.objectContaining({ token: "c", ok: false, deviceNotRegistered: false }),
    ]);
  });

  it("si FCM falla entero no lanza, y sin credenciales de Apple no borra los dispositivos iOS", async () => {
    const { PushSender } = await import("@/infra/push.service");
    sendEach.mockRejectedValueOnce(new Error("sin red"));

    const res = await PushSender.send([
      mensaje("a", PlataformaDispositivo.ANDROID),
      mensaje("i", PlataformaDispositivo.IOS),
    ]);

    expect(res).toEqual([
      { token: "a", ok: false, deviceNotRegistered: false, error: "SendFailed" },
      { token: "i", ok: false, deviceNotRegistered: false, error: "ApnsNotConfigured" },
    ]);
  });
});
