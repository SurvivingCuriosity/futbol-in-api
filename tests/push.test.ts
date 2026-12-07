import { PushSender } from "@/infra/push.service";
import { DispositivoModel } from "@/modules/Dispositivos/dispositivo.model";
import { BloqueoModel } from "@/modules/Moderacion/bloqueo.model";
import { FanoutService } from "@/modules/Notificaciones/fanout.service";
import { NotifCuotaModel, PushTicketModel } from "@/modules/Notificaciones/notificacion.models";
import { NotificacionService } from "@/modules/Notificaciones/notificacion.service";
import { PartidaModel } from "@/modules/Partidas/partida.model";
import { MadridTime } from "@/utils/madridTime";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALBA,
  api,
  bearer,
  clearPushes,
  createPlayer,
  createSpot,
  MADRID,
  publishPartida,
  registerDevice,
  SALAMANCA,
  sentPushes,
} from "./helpers";

const MIN = 60_000;
const post = (token: string, ruta: string) => api().post(ruta).set(bearer(token));
const fanoutEstado = async (id: string) =>
  (await PartidaModel.findById(id).lean())?.notif?.fanoutEstado;

/** Jugador con zona en Salamanca y un dispositivo registrado */
const createReachablePlayer = async (
  username: string,
  zona: { lat: number; lng: number; radioKm?: number } = SALAMANCA
) => {
  const player = await createPlayer(username, zona);
  const pushToken = await registerDevice(player);
  return { ...player, pushToken };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("aviso de partida nueva en tu zona", () => {
  it("llega a quien tiene el futbolín dentro de su zona, con el texto y destino correctos", async () => {
    const ana = await createReachablePlayer("ana");
    const pablo = await createReachablePlayer("pablo");
    const spot = await createSpot("Bar Manolo");

    const { id } = (await publishPartida(ana.token, String(spot._id), { plazas: 3 })).body.data;

    const pushes = await sentPushes();
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({
      to: pablo.pushToken,
      title: "Partida en Bar Manolo",
      body: "ana busca 3 jugadores · ahora · Salamanca",
      channelId: "partidas-zona",
      priority: "default",
      data: { v: 1, tipo: "partida_nueva_zona", partidaId: id, url: `/partida/${id}` },
    });
    expect(await fanoutEstado(id)).toBe("hecho");
  });

  it("adapta el texto a una partida abierta y a una programada", async () => {
    const ana = await createReachablePlayer("ana");
    await createReachablePlayer("pablo");
    const spot = await createSpot("Bar Manolo");
    vi.spyOn(MadridTime, "describeWhen").mockReturnValue("mañana 19:30");

    await publishPartida(ana.token, String(spot._id), { plazas: null, cuando: { tipo: "en_30" } });
    await publishPartida(ana.token, String(spot._id), {
      plazas: 1,
      cuando: { tipo: "programada", inicio: new Date(Date.now() + 24 * 60 * MIN).toISOString() },
    });

    expect((await sentPushes()).map((p) => p.body)).toEqual([
      "ana busca gente para jugar · en 30 min · Salamanca",
      "ana busca 1 jugador · mañana 19:30 · Salamanca",
    ]);
  });

  it("respeta el radio de cada usuario", async () => {
    const ana = await createPlayer("ana");
    const radio15 = await createReachablePlayer("quince", { ...SALAMANCA, radioKm: 15 });
    const radio30 = await createReachablePlayer("treinta", { ...SALAMANCA, radioKm: 30 });
    const enMadrid = await createReachablePlayer("madrid", MADRID);
    // Alba de Tormes está a ~20 km de Salamanca
    const spot = await createSpot("Bar de Alba", ALBA);

    await publishPartida(ana.token, String(spot._id));

    const destinatarios = (await sentPushes()).map((p) => p.to);
    expect(destinatarios).toEqual([radio30.pushToken]);
    expect(destinatarios).not.toContain(radio15.pushToken);
    expect(destinatarios).not.toContain(enMadrid.pushToken);
  });

  it("no avisa al creador, a quien desactivó los avisos, ni a quien no tiene zona o dispositivo", async () => {
    const ana = await createReachablePlayer("ana");
    const silenciado = await createReachablePlayer("silenciado");
    await api().patch("/user/notificaciones").set(bearer(silenciado.token)).send({ partidasZona: false });
    await createPlayer("sinmovil", SALAMANCA);
    const sinZona = await createPlayer("sinzona");
    await registerDevice(sinZona);
    const spot = await createSpot();

    const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;

    expect(await sentPushes()).toEqual([]);
    expect(await fanoutEstado(id)).toBe("hecho");
    // Quien no puede recibir el aviso no gasta su cupo diario
    expect(await NotifCuotaModel.countDocuments()).toBe(0);
  });

  it("no avisa entre usuarios bloqueados, en ninguno de los dos sentidos", async () => {
    const ana = await createReachablePlayer("ana");
    const pablo = await createReachablePlayer("pablo");
    const lucia = await createReachablePlayer("lucia");
    await BloqueoModel.create({ blockerId: pablo.id, blockedId: ana.id });
    await BloqueoModel.create({ blockerId: ana.id, blockedId: lucia.id });
    const marta = await createReachablePlayer("marta");
    const spot = await createSpot();

    await publishPartida(ana.token, String(spot._id));

    expect((await sentPushes()).map((p) => p.to)).toEqual([marta.pushToken]);
  });

  it("como mucho 3 avisos de zona al día por usuario", async () => {
    const pablo = await createReachablePlayer("pablo");
    const spot = await createSpot();
    const creadores = [await createPlayer("ana"), await createPlayer("lucia")];
    for (const creador of creadores) {
      await publishPartida(creador.token, String(spot._id));
      await publishPartida(creador.token, String(spot._id));
    }

    const paraPablo = (await sentPushes()).filter((p) => p.to === pablo.pushToken);

    expect(paraPablo).toHaveLength(3);
    const cuota = await NotifCuotaModel.findOne({ userId: pablo.id }).lean();
    expect(cuota?.count).toBe(3);
  });

  it("repetir el envío de una partida no avisa dos veces a nadie", async () => {
    const ana = await createPlayer("ana");
    await createReachablePlayer("pablo");
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;
    expect(await sentPushes()).toHaveLength(1);

    // Ya enviado: no hace nada
    await FanoutService.run(id);
    // Envío interrumpido a medias y reintentado por la tarea programada
    await PartidaModel.updateOne({ _id: id }, { "notif.fanoutEstado": "pendiente" });
    await FanoutService.run(id);

    expect(await sentPushes()).toHaveLength(1);
    expect(await fanoutEstado(id)).toBe("hecho");
  });

  it("dos procesos a la vez no envían el aviso por duplicado", async () => {
    const ana = await createPlayer("ana");
    await createReachablePlayer("pablo");
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;
    await clearPushes();
    await NotifCuotaModel.deleteMany({});
    await PartidaModel.updateOne({ _id: id }, { "notif.fanoutEstado": "pendiente" });

    await Promise.all([FanoutService.run(id), FanoutService.run(id), FanoutService.run(id)]);

    expect(await sentPushes()).toHaveLength(1);
  });
});

describe("silencio nocturno", () => {
  it("una partida inmediata creada de noche no avisa a la zona", async () => {
    const ana = await createPlayer("ana");
    await createReachablePlayer("pablo");
    const spot = await createSpot();
    vi.spyOn(MadridTime, "isQuietHours").mockReturnValue(true);

    const res = await publishPartida(ana.token, String(spot._id));

    expect(res.status).toBe(200);
    expect(await sentPushes()).toEqual([]);
    expect(await fanoutEstado(res.body.data.id)).toBe("omitido");
  });

  it("una programada creada de noche se avisa por la mañana", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createReachablePlayer("pablo");
    const spot = await createSpot();
    const quiet = vi.spyOn(MadridTime, "isQuietHours").mockReturnValue(true);

    const { id } = (
      await publishPartida(ana.token, String(spot._id), {
        cuando: { tipo: "programada", inicio: new Date(Date.now() + 20 * 60 * MIN).toISOString() },
      })
    ).body.data;
    expect(await sentPushes()).toEqual([]);
    expect(await fanoutEstado(id)).toBe("diferido");

    quiet.mockReturnValue(false);
    await FanoutService.run(id);

    expect((await sentPushes()).map((p) => p.to)).toEqual([pablo.pushToken]);
    expect(await fanoutEstado(id)).toBe("hecho");
  });

  it("si la programada se cancela durante la noche, por la mañana no se avisa", async () => {
    const ana = await createPlayer("ana");
    await createReachablePlayer("pablo");
    const spot = await createSpot();
    const quiet = vi.spyOn(MadridTime, "isQuietHours").mockReturnValue(true);
    const { id } = (
      await publishPartida(ana.token, String(spot._id), {
        cuando: { tipo: "programada", inicio: new Date(Date.now() + 20 * 60 * MIN).toISOString() },
      })
    ).body.data;
    await post(ana.token, `/partidas/${id}/cancelar`);

    quiet.mockReturnValue(false);
    await FanoutService.run(id);

    expect((await sentPushes()).filter((p) => p.data.tipo === "partida_nueva_zona")).toEqual([]);
    expect(await fanoutEstado(id)).toBe("omitido");
  });

  it("el tramo 23:00–09:00 se calcula en hora de Madrid, también en los cambios de hora", () => {
    const quiet = (iso: string) => MadridTime.isQuietHours(new Date(iso), 23, 9);

    // Invierno (UTC+1)
    expect(quiet("2026-12-10T21:59:00Z")).toBe(false); // 22:59
    expect(quiet("2026-12-10T22:00:00Z")).toBe(true); // 23:00
    expect(quiet("2026-12-11T07:59:00Z")).toBe(true); // 08:59
    expect(quiet("2026-12-11T08:00:00Z")).toBe(false); // 09:00
    // Verano (UTC+2)
    expect(quiet("2026-07-10T20:59:00Z")).toBe(false); // 22:59
    expect(quiet("2026-07-10T21:00:00Z")).toBe(true); // 23:00
    // Mañana del cambio a horario de verano (29 de marzo de 2026)
    expect(quiet("2026-03-29T06:59:00Z")).toBe(true); // 08:59
    expect(quiet("2026-03-29T07:00:00Z")).toBe(false); // 09:00
    // Mañana del cambio a horario de invierno (25 de octubre de 2026)
    expect(quiet("2026-10-25T07:59:00Z")).toBe(true); // 08:59
    expect(quiet("2026-10-25T08:00:00Z")).toBe(false); // 09:00
  });

  it("con inicio y fin iguales el silencio queda desactivado", () => {
    expect(MadridTime.isQuietHours(new Date("2026-12-10T02:00:00Z"), 0, 0)).toBe(false);
  });

  it("el día del tope diario cambia a medianoche de Madrid, no de UTC", () => {
    expect(MadridTime.dayKey(new Date("2026-07-10T21:59:00Z"))).toBe("2026-07-10"); // 23:59
    expect(MadridTime.dayKey(new Date("2026-07-10T22:00:00Z"))).toBe("2026-07-11"); // 00:00
  });

  it("describe la hora de una partida programada en hora de Madrid", () => {
    const now = new Date("2026-12-10T10:00:00Z"); // jueves 11:00
    expect(MadridTime.describeWhen(new Date("2026-12-10T18:30:00Z"), now)).toBe("hoy 19:30");
    expect(MadridTime.describeWhen(new Date("2026-12-11T18:30:00Z"), now)).toBe("mañana 19:30");
    expect(MadridTime.describeWhen(new Date("2026-12-12T18:30:00Z"), now)).toBe("sáb 19:30");
  });
});

describe("avisos de tus propias partidas", () => {
  /** Partida de ana (con móvil); pablo y lucia tienen móvil pero no zona */
  const setup = async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const lucia = await createPlayer("lucia");
    const tokens = {
      ana: await registerDevice(ana),
      pablo: await registerDevice(pablo),
      lucia: await registerDevice(lucia),
    };
    const spot = await createSpot("Bar Manolo");
    const { id } = (await publishPartida(ana.token, String(spot._id), { plazas: 3 })).body.data;
    return { ana, pablo, lucia, tokens, id };
  };

  it("al apuntarse alguien se avisa al creador", async () => {
    const { pablo, tokens, id } = await setup();

    await post(pablo.token, `/partidas/${id}/apuntarse`);

    expect(await sentPushes()).toEqual([
      expect.objectContaining({
        to: tokens.ana,
        title: "pablo se ha apuntado",
        body: "Ya sois 2 en Bar Manolo",
        channelId: "mis-partidas",
        priority: "high",
        data: expect.objectContaining({ tipo: "partida_apuntado", url: `/partida/${id}` }),
      }),
    ]);
  });

  it("al salir alguien se avisa al creador", async () => {
    const { pablo, tokens, id } = await setup();
    await post(pablo.token, `/partidas/${id}/apuntarse`);
    await clearPushes();

    await post(pablo.token, `/partidas/${id}/salir`);

    expect(await sentPushes()).toEqual([
      expect.objectContaining({
        to: tokens.ana,
        title: "pablo ha salido de la partida",
        body: "Te has quedado solo en Bar Manolo",
      }),
    ]);
  });

  it("al expulsar se avisa solo al expulsado", async () => {
    const { ana, pablo, lucia, tokens, id } = await setup();
    await post(pablo.token, `/partidas/${id}/apuntarse`);
    await post(lucia.token, `/partidas/${id}/apuntarse`);
    await clearPushes();

    await api().delete(`/partidas/${id}/participantes/${pablo.id}`).set(bearer(ana.token));

    const pushes = await sentPushes();
    expect(pushes.map((p) => p.to)).toEqual([tokens.pablo]);
    expect(pushes[0].title).toBe("Ya no estás en la partida");
  });

  it("al cancelar se avisa a todos los apuntados menos a quien cancela", async () => {
    const { ana, pablo, lucia, tokens, id } = await setup();
    await post(pablo.token, `/partidas/${id}/apuntarse`);
    await post(lucia.token, `/partidas/${id}/apuntarse`);
    await clearPushes();

    await post(ana.token, `/partidas/${id}/cancelar`);

    const pushes = await sentPushes();
    expect(pushes.map((p) => p.to).sort()).toEqual([tokens.lucia, tokens.pablo].sort());
    expect(pushes[0]).toMatchObject({
      title: "Partida cancelada",
      body: "ana ha cancelado la partida en Bar Manolo",
    });
  });

  it("estos avisos no cuentan para el tope diario de avisos de zona", async () => {
    const { pablo, id } = await setup();
    await post(pablo.token, `/partidas/${id}/apuntarse`);

    expect(await NotifCuotaModel.countDocuments()).toBe(0);
  });

  it("si el envío de avisos falla, la acción del usuario se completa igualmente", async () => {
    const { pablo, id } = await setup();
    vi.mocked(PushSender.send).mockRejectedValueOnce(new Error("Expo caído"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await post(pablo.token, `/partidas/${id}/apuntarse`);

    expect(res.status).toBe(200);
    expect(res.body.data.numParticipantes).toBe(2);
    expect(log).toHaveBeenCalled();
  });
});

describe("avisos del chat", () => {
  let seq = 0;
  const send = (token: string, id: string, texto: string) =>
    api().post(`/partidas/${id}/mensajes`).set(bearer(token)).send({ texto, clientId: `p-${++seq}` });

  const setup = async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const lucia = await createPlayer("lucia");
    const tokens = {
      ana: await registerDevice(ana),
      pablo: await registerDevice(pablo),
      lucia: await registerDevice(lucia),
    };
    const spot = await createSpot("Bar Manolo");
    const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;
    await post(pablo.token, `/partidas/${id}/apuntarse`);
    await post(lucia.token, `/partidas/${id}/apuntarse`);
    await clearPushes();
    return { ana, pablo, lucia, tokens, id };
  };

  it("un mensaje avisa al resto de participantes y abre el chat al tocarlo", async () => {
    const { pablo, tokens, id } = await setup();

    await send(pablo.token, id, "llego en 10 min");

    const pushes = await sentPushes();
    expect(pushes.map((p) => p.to).sort()).toEqual([tokens.ana, tokens.lucia].sort());
    expect(pushes[0]).toMatchObject({
      title: "pablo · Bar Manolo",
      body: "llego en 10 min",
      channelId: "chat",
      priority: "high",
      data: { v: 1, tipo: "chat_mensaje", partidaId: id, url: `/partida/${id}/chat` },
    });
  });

  it("recorta los mensajes largos en la notificación", async () => {
    const { pablo, id } = await setup();

    await send(pablo.token, id, "a".repeat(300));

    const [push] = await sentPushes();
    expect(push.body.length).toBeLessThanOrEqual(120);
    expect(push.body.endsWith("…")).toBe(true);
  });

  it("como mucho un aviso por persona y partida cada minuto", async () => {
    const { ana, pablo, tokens, id } = await setup();

    await send(pablo.token, id, "uno");
    await send(pablo.token, id, "dos");
    await send(pablo.token, id, "tres");
    expect((await sentPushes()).filter((p) => p.to === tokens.ana)).toHaveLength(1);

    // Pasado el minuto vuelve a avisar
    await PartidaModel.updateOne(
      { _id: id, "participantes.userId": ana.id },
      { $set: { "participantes.$.ultimoPushChatAt": new Date(Date.now() - 2 * MIN) } }
    );
    await send(pablo.token, id, "cuatro");

    expect((await sentPushes()).filter((p) => p.to === tokens.ana)).toHaveLength(2);
  });

  it("no avisa a quien tiene un bloqueo con el autor", async () => {
    const { pablo, lucia, tokens, id } = await setup();
    await BloqueoModel.create({ blockerId: lucia.id, blockedId: pablo.id });

    await send(pablo.token, id, "hola");

    expect((await sentPushes()).map((p) => p.to)).toEqual([tokens.ana]);
  });

  it("reenviar el mismo mensaje no repite el aviso", async () => {
    const { pablo, id } = await setup();
    const body = { texto: "hola", clientId: "repetido" };
    await api().post(`/partidas/${id}/mensajes`).set(bearer(pablo.token)).send(body);
    await clearPushes();

    await api().post(`/partidas/${id}/mensajes`).set(bearer(pablo.token)).send(body);

    expect(await sentPushes()).toEqual([]);
  });
});

describe("dispositivos que ya no existen", () => {
  it("si Expo rechaza un token al enviar, el dispositivo se da de baja", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createReachablePlayer("pablo");
    const spot = await createSpot();
    vi.mocked(PushSender.send).mockResolvedValueOnce([
      { token: pablo.pushToken, ok: false, deviceNotRegistered: true, error: "DeviceNotRegistered" },
    ]);

    await publishPartida(ana.token, String(spot._id));

    expect(await DispositivoModel.countDocuments({ token: pablo.pushToken })).toBe(0);
    expect(await PushTicketModel.countDocuments()).toBe(0);
  });

  it("los recibos de entrega dan de baja el dispositivo cuando la app se desinstaló", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createReachablePlayer("pablo");
    const lucia = await createReachablePlayer("lucia");
    const spot = await createSpot();
    await publishPartida(ana.token, String(spot._id));
    const tickets = await PushTicketModel.find().lean();
    expect(tickets).toHaveLength(2);
    const dePablo = tickets.find((t) => t.token === pablo.pushToken)!;
    const deLucia = tickets.find((t) => t.token === lucia.pushToken)!;
    vi.mocked(PushSender.getReceipts).mockResolvedValueOnce({
      [dePablo.ticketId]: { ok: false, deviceNotRegistered: true, error: "DeviceNotRegistered" },
      [deLucia.ticketId]: { ok: true },
    });

    // Demasiado pronto: Expo aún no tiene el resultado
    expect(await NotificacionService.procesarRecibos()).toEqual({ revisados: 0, bajas: 0 });

    const resultado = await NotificacionService.procesarRecibos(new Date(Date.now() + 20 * MIN));

    expect(resultado).toEqual({ revisados: 2, bajas: 1 });
    expect(await DispositivoModel.countDocuments({ token: pablo.pushToken })).toBe(0);
    expect(await DispositivoModel.countDocuments({ token: lucia.pushToken })).toBe(1);
    expect(await PushTicketModel.countDocuments()).toBe(0);
  });
});
