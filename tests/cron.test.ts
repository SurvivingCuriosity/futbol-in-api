import { verifyGoogleIdToken } from "@/infra/oidc.service";
import { DispositivoModel } from "@/modules/Dispositivos/dispositivo.model";
import { CronService } from "@/modules/_Internal/cron.service";
import { PartidaModel } from "@/modules/Partidas/partida.model";
import { UserModel } from "@/modules/User/user.model";
import { MadridTime } from "@/utils/madridTime";
import { EstadoPartidaGuardado } from "futbol-in-core/enum";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  bearer,
  clearPushes,
  createPlayer,
  createSpot,
  publishPartida,
  registerDevice,
  SALAMANCA,
  sentPushes,
} from "./helpers";

// La verificación de la firma de Google se sustituye: no hay red en los tests.
vi.mock("@/infra/oidc.service", () => ({ verifyGoogleIdToken: vi.fn() }));

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const SCHEDULER = "scheduler@test.iam.gserviceaccount.com";
const post = (token: string, ruta: string) => api().post(ruta).set(bearer(token));
const jugadas = async (id: string) => (await UserModel.findById(id).lean())?.partidasJugadas;
const inMinutes = (n: number) => new Date(Date.now() + n * MIN);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /internal/cron/tick", () => {
  const tick = (auth?: string) => {
    const req = api().post("/internal/cron/tick");
    return auth ? req.set("Authorization", auth) : req;
  };

  beforeEach(() => {
    vi.mocked(verifyGoogleIdToken).mockResolvedValue({ email: SCHEDULER, emailVerified: true });
  });

  it("se ejecuta con un token de la cuenta de servicio del programador", async () => {
    const res = await tick("Bearer token-de-google");

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      partidas: { finalizadas: 0, contadas: 0 },
      recordatorios: { enviados: 0 },
      errores: [],
    });
    expect(verifyGoogleIdToken).toHaveBeenCalledWith("token-de-google", "https://api.test");
  });

  it("rechaza la llamada sin token", async () => {
    expect((await tick()).status).toBe(401);
  });

  it("rechaza un token con firma o audiencia inválidas", async () => {
    vi.mocked(verifyGoogleIdToken).mockRejectedValue(new Error("Wrong recipient"));
    expect((await tick("Bearer falso")).status).toBe(403);
  });

  it("rechaza un token válido de Google pero de otra cuenta", async () => {
    vi.mocked(verifyGoogleIdToken).mockResolvedValue({
      email: "otra-cuenta@gmail.com",
      emailVerified: true,
    });
    expect((await tick("Bearer de-otro")).status).toBe(403);
  });

  it("no acepta el token de sesión de un usuario, ni siquiera administrador", async () => {
    const admin = await createPlayer("admin");
    await UserModel.updateOne({ _id: admin.id }, { role: ["user", "admin"] });
    vi.mocked(verifyGoogleIdToken).mockRejectedValue(new Error("Invalid token"));

    expect((await tick(`Bearer ${admin.token}`)).status).toBe(403);
  });

  it("queda cerrado si falta la configuración", async () => {
    vi.stubEnv("CRON_SERVICE_ACCOUNT", "");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    expect((await tick("Bearer token-de-google")).status).toBe(403);
    expect(log).toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});

describe("finalizar partidas", () => {
  const partidaJugada = async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;
    await post(pablo.token, `/partidas/${id}/apuntarse`);
    await PartidaModel.updateOne({ _id: id }, { finAt: inMinutes(-1) });
    return { ana, pablo, id };
  };

  it("cierra la partida al pasar su hora de fin y suma una partida jugada a cada participante", async () => {
    const { ana, pablo, id } = await partidaJugada();

    const res = await CronService.tick();

    expect(res.partidas).toEqual({ finalizadas: 1, contadas: 1 });
    const partida = await PartidaModel.findById(id).lean();
    expect(partida?.estado).toBe(EstadoPartidaGuardado.FINALIZADA);
    expect(partida?.finalizadaAt).toBeInstanceOf(Date);
    expect(await jugadas(ana.id)).toBe(1);
    expect(await jugadas(pablo.id)).toBe(1);
  });

  it("ejecutarlo varias veces, incluso a la vez, no cuenta la partida dos veces", async () => {
    const { ana, pablo } = await partidaJugada();

    await Promise.all([CronService.tick(), CronService.tick(), CronService.tick()]);
    await CronService.tick();

    expect(await jugadas(ana.id)).toBe(1);
    expect(await jugadas(pablo.id)).toBe(1);
  });

  it("una partida a la que no se apuntó nadie se cierra pero no cuenta como jugada", async () => {
    const ana = await createPlayer("ana");
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;
    await PartidaModel.updateOne({ _id: id }, { finAt: inMinutes(-1) });

    const res = await CronService.tick();

    expect(res.partidas).toEqual({ finalizadas: 1, contadas: 0 });
    expect(await jugadas(ana.id)).toBe(0);
  });

  it("no toca las canceladas ni las que aún no han terminado", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const spot = await createSpot();
    const cancelada = (await publishPartida(ana.token, String(spot._id))).body.data.id;
    const enCurso = (await publishPartida(ana.token, String(spot._id))).body.data.id;
    await post(pablo.token, `/partidas/${cancelada}/apuntarse`);
    await post(pablo.token, `/partidas/${enCurso}/apuntarse`);
    await post(ana.token, `/partidas/${cancelada}/cancelar`);
    await PartidaModel.updateOne({ _id: cancelada }, { finAt: inMinutes(-1) });

    const res = await CronService.tick();

    expect(res.partidas).toEqual({ finalizadas: 0, contadas: 0 });
    expect((await PartidaModel.findById(cancelada).lean())?.estado).toBe(EstadoPartidaGuardado.CANCELADA);
    expect((await PartidaModel.findById(enCurso).lean())?.estado).toBe(EstadoPartidaGuardado.ACTIVA);
    expect(await jugadas(pablo.id)).toBe(0);
  });

  it("el contador aparece en el perfil", async () => {
    const { ana } = await partidaJugada();
    await CronService.tick();

    const me = await api().get("/user/me").set(bearer(ana.token));
    const publico = await api().get("/user/byUsername").query({ username: "ana" });

    expect(me.body.data.partidasJugadas).toBe(1);
    expect(publico.body.data.user.partidasJugadas).toBe(1);
  });
});

describe("recordatorios", () => {
  /** Partida programada para mañana con ana y pablo, ambos con móvil */
  const programada = async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const tokens = [await registerDevice(ana), await registerDevice(pablo)];
    const spot = await createSpot("Bar Manolo");
    const { id } = (
      await publishPartida(ana.token, String(spot._id), {
        cuando: { tipo: "programada", inicio: inMinutes(24 * 60).toISOString() },
      })
    ).body.data;
    await post(pablo.token, `/partidas/${id}/apuntarse`);
    await clearPushes();
    return { ana, pablo, tokens, id };
  };

  it("avisa a todos los apuntados cuando faltan 30 minutos, una sola vez", async () => {
    const { tokens, id } = await programada();
    await PartidaModel.updateOne({ _id: id }, { inicio: inMinutes(28) });

    const primera = await CronService.tick();
    const segunda = await CronService.tick();

    expect(primera.recordatorios).toEqual({ enviados: 1 });
    expect(segunda.recordatorios).toEqual({ enviados: 0 });
    const pushes = await sentPushes();
    expect(pushes.map((p) => p.to).sort()).toEqual([...tokens].sort());
    expect(pushes[0]).toMatchObject({
      title: "Tu partida empieza en 28 min",
      body: "Bar Manolo · sois 2",
      channelId: "mis-partidas",
      data: { tipo: "partida_recordatorio", url: `/partida/${id}` },
    });
  });

  it("no avisa todavía si falta más de media hora", async () => {
    const { id } = await programada();
    await PartidaModel.updateOne({ _id: id }, { inicio: inMinutes(45) });

    const res = await CronService.tick();

    expect(res.recordatorios).toEqual({ enviados: 0 });
    expect(await sentPushes()).toEqual([]);
  });

  it("no recuerda una partida cancelada", async () => {
    const { ana, id } = await programada();
    await post(ana.token, `/partidas/${id}/cancelar`);
    await clearPushes();
    await PartidaModel.updateOne({ _id: id }, { inicio: inMinutes(20) });

    await CronService.tick();

    expect(await sentPushes()).toEqual([]);
  });

  it("una partida publicada con menos de una hora de margen no lleva recordatorio", async () => {
    const ana = await createPlayer("ana");
    await registerDevice(ana);
    const spot = await createSpot();
    const { id } = (
      await publishPartida(ana.token, String(spot._id), {
        cuando: { tipo: "programada", inicio: inMinutes(40).toISOString() },
      })
    ).body.data;
    await PartidaModel.updateOne({ _id: id }, { inicio: inMinutes(20) });

    const res = await CronService.tick();

    expect(res.recordatorios).toEqual({ enviados: 0 });
  });

  it("las partidas inmediatas no llevan recordatorio", async () => {
    const ana = await createPlayer("ana");
    await registerDevice(ana);
    const spot = await createSpot();
    await publishPartida(ana.token, String(spot._id), { cuando: { tipo: "en_30" } });

    const res = await CronService.tick();

    expect(res.recordatorios).toEqual({ enviados: 0 });
  });
});

describe("avisos de zona pendientes", () => {
  it("envía por la mañana el aviso de una programada creada de noche", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo", SALAMANCA);
    const pushToken = await registerDevice(pablo);
    const spot = await createSpot();
    const quiet = vi.spyOn(MadridTime, "isQuietHours").mockReturnValue(true);
    await publishPartida(ana.token, String(spot._id), {
      cuando: { tipo: "programada", inicio: inMinutes(20 * 60).toISOString() },
    });

    // Sigue siendo de noche: no se envía
    const deNoche = await CronService.tick();
    expect(deNoche.avisosZona).toEqual({ revisadas: 1, enviados: 0 });
    expect(await sentPushes()).toEqual([]);

    quiet.mockReturnValue(false);
    const deDia = await CronService.tick();

    expect(deDia.avisosZona).toEqual({ revisadas: 1, enviados: 1 });
    expect((await sentPushes()).map((p) => p.to)).toEqual([pushToken]);
    expect((await CronService.tick()).avisosZona).toEqual({ revisadas: 0, enviados: 0 });
  });

  it("completa un aviso que quedó a medias al crear la partida", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo", SALAMANCA);
    await registerDevice(pablo);
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;
    await clearPushes();
    // Simula un proceso que murió mientras enviaba, hace 15 minutos
    await PartidaModel.updateOne(
      { _id: id },
      { "notif.fanoutEstado": "enviando", "notif.fanoutClaimAt": inMinutes(-15) }
    );

    const res = await CronService.tick();

    expect(res.avisosZona).toMatchObject({ revisadas: 1 });
    expect((await PartidaModel.findById(id).lean())?.notif?.fanoutEstado).toBe("hecho");
    // A pablo ya se le avisó en el primer intento: no se repite
    expect(await sentPushes()).toEqual([]);
  });
});

describe("limpieza y resistencia a fallos", () => {
  it("da de baja los dispositivos que llevan 180 días sin abrir la app", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    await registerDevice(ana);
    const viejo = await registerDevice(pablo);
    await DispositivoModel.updateOne({ token: viejo }, { lastSeenAt: new Date(Date.now() - 181 * DAY) });

    const res = await CronService.tick();

    expect(res.dispositivos).toEqual({ eliminados: 1 });
    expect(await DispositivoModel.countDocuments()).toBe(1);
  });

  it("si un paso falla, los demás se ejecutan y el fallo queda registrado", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;
    await post(pablo.token, `/partidas/${id}/apuntarse`);
    await PartidaModel.updateOne({ _id: id }, { finAt: inMinutes(-1) });
    vi.spyOn(DispositivoModel, "deleteMany").mockRejectedValue(new Error("base de datos caída"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await CronService.tick();

    expect(res.errores).toEqual(["dispositivos"]);
    expect(res.partidas).toEqual({ finalizadas: 1, contadas: 1 });
    expect(log).toHaveBeenCalled();
  });
});
