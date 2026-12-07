import { BloqueoModel } from "@/modules/Moderacion/bloqueo.model";
import { MensajeModel } from "@/modules/Partidas/mensaje.model";
import { PartidaModel } from "@/modules/Partidas/partida.model";
import { UserModel } from "@/modules/User/user.model";
import { describe, expect, it } from "vitest";
import { api, bearer, createPlayer, createSpot, publishPartida } from "./helpers";

const MIN = 60_000;
let seq = 0;
const send = (token: string, partidaId: string, texto: string, clientId = `c-${++seq}`) =>
  api().post(`/partidas/${partidaId}/mensajes`).set(bearer(token)).send({ texto, clientId });
const list = (token: string, partidaId: string, query: Record<string, string> = {}) =>
  api().get(`/partidas/${partidaId}/mensajes`).query(query).set(bearer(token));
const textos = (res: { body: { data: { mensajes: { texto: string }[] } } }) =>
  res.body.data.mensajes.map((m) => m.texto);

/** Partida de ana con pablo apuntado; lucia queda fuera */
const setup = async () => {
  const ana = await createPlayer("ana");
  const pablo = await createPlayer("pablo");
  const lucia = await createPlayer("lucia");
  const spot = await createSpot();
  const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;
  await api().post(`/partidas/${id}/apuntarse`).set(bearer(pablo.token));
  return { ana, pablo, lucia, id };
};

describe("chat de la partida", () => {
  it("los participantes se escriben y leen en orden cronológico", async () => {
    const { ana, pablo, id } = await setup();

    const enviado = await send(ana.token, id, "  ¿llegáis ya?  ");
    await send(pablo.token, id, "en 10 min");

    expect(enviado.status).toBe(200);
    expect(enviado.body.data).toMatchObject({
      partidaId: id,
      autorId: ana.id,
      autorName: "ana",
      texto: "¿llegáis ya?",
    });

    const res = await list(pablo.token, id);
    expect(textos(res)).toEqual(["¿llegáis ya?", "en 10 min"]);
    expect(res.body.data.cerrado).toBe(false);
    expect(res.body.data.hasMore).toBe(false);

    const partida = await PartidaModel.findById(id).lean();
    expect(partida?.numMensajes).toBe(2);
  });

  it("quien no está apuntado no puede leer ni escribir", async () => {
    const { ana, lucia, id } = await setup();
    await send(ana.token, id, "hola");

    const lectura = await list(lucia.token, id);
    const escritura = await send(lucia.token, id, "me cuelo");

    expect(lectura.status).toBe(403);
    expect(lectura.body.error.code).toBe("NO_PARTICIPANTE");
    expect(escritura.status).toBe(403);
    expect(await MensajeModel.countDocuments()).toBe(1);
  });

  it("quien sale de la partida pierde el acceso al chat", async () => {
    const { ana, pablo, id } = await setup();
    await send(ana.token, id, "hola");
    await api().post(`/partidas/${id}/salir`).set(bearer(pablo.token));

    const res = await list(pablo.token, id);

    expect(res.status).toBe(403);
  });

  it("reenviar el mismo mensaje no lo duplica", async () => {
    const { ana, id } = await setup();

    const [a, b, c] = await Promise.all([
      send(ana.token, id, "voy tarde", "mismo-id"),
      send(ana.token, id, "voy tarde", "mismo-id"),
      send(ana.token, id, "voy tarde", "mismo-id"),
    ]);

    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(new Set([a.body.data.id, b.body.data.id, c.body.data.id]).size).toBe(1);
    expect(await MensajeModel.countDocuments()).toBe(1);
    expect((await PartidaModel.findById(id).lean())?.numMensajes).toBe(1);
  });

  it("rechaza mensajes vacíos o de más de 500 caracteres", async () => {
    const { ana, id } = await setup();

    expect((await send(ana.token, id, "   ")).status).toBe(400);
    expect((await send(ana.token, id, "x".repeat(501))).status).toBe(400);
    expect((await send(ana.token, id, "x".repeat(500))).status).toBe(200);
  });

  it("limita a 20 mensajes por minuto y persona", async () => {
    const { ana, pablo, id } = await setup();
    for (let i = 0; i < 20; i++) await send(ana.token, id, `mensaje ${i}`);

    const exceso = await send(ana.token, id, "uno más");
    const deOtro = await send(pablo.token, id, "yo sí puedo");

    expect(exceso.status).toBe(429);
    expect(exceso.body.error.code).toBe("LIMITE_MENSAJES");
    expect(deOtro.status).toBe(200);
  });
});

describe("paginación del chat", () => {
  const conMensajes = async (n: number) => {
    const ctx = await setup();
    const ids: string[] = [];
    for (let i = 1; i <= n; i++) {
      ids.push((await send(ctx.ana.token, ctx.id, `m${i}`)).body.data.id);
    }
    return { ...ctx, ids };
  };

  it("sin cursor devuelve los últimos y avisa de que hay más", async () => {
    const { pablo, id } = await conMensajes(5);

    const res = await list(pablo.token, id, { limit: "3" });

    expect(textos(res)).toEqual(["m3", "m4", "m5"]);
    expect(res.body.data.hasMore).toBe(true);
  });

  it("'before' carga el historial anterior", async () => {
    const { pablo, id, ids } = await conMensajes(5);

    const res = await list(pablo.token, id, { limit: "3", before: ids[2] });

    expect(textos(res)).toEqual(["m1", "m2"]);
    expect(res.body.data.hasMore).toBe(false);
  });

  it("'after' devuelve solo las novedades (lo que usa el sondeo)", async () => {
    const { ana, pablo, id, ids } = await conMensajes(3);

    const sinNovedades = await list(pablo.token, id, { after: ids[2] });
    await send(ana.token, id, "nuevo");
    const conNovedades = await list(pablo.token, id, { after: ids[2] });

    expect(textos(sinNovedades)).toEqual([]);
    expect(textos(conNovedades)).toEqual(["nuevo"]);
  });
});

describe("cierre del chat", () => {
  it("al terminar la partida se puede leer pero no escribir", async () => {
    const { ana, pablo, id } = await setup();
    await send(ana.token, id, "buena partida");
    await PartidaModel.updateOne({ _id: id }, { finAt: new Date(Date.now() - MIN) });

    const lectura = await list(pablo.token, id);
    const escritura = await send(pablo.token, id, "otra mañana?");

    expect(textos(lectura)).toEqual(["buena partida"]);
    expect(lectura.body.data.cerrado).toBe(true);
    expect(escritura.status).toBe(410);
    expect(escritura.body.error.code).toBe("CHAT_CERRADO");
  });

  it("al cancelar la partida el chat queda cerrado", async () => {
    const { ana, pablo, id } = await setup();
    await api().post(`/partidas/${id}/cancelar`).set(bearer(ana.token));

    const res = await send(pablo.token, id, "vaya");

    expect(res.status).toBe(410);
  });

  it("los mensajes caducan 30 días después del fin de la partida", async () => {
    const { ana, id } = await setup();
    await send(ana.token, id, "hola");

    const partida = await PartidaModel.findById(id).lean();
    const mensaje = await MensajeModel.findOne().lean();

    expect(mensaje!.expireAt.getTime() - partida!.finAt.getTime()).toBe(30 * 24 * 60 * MIN);
  });
});

describe("moderación en el chat", () => {
  it("no se ven los mensajes de un usuario con el que hay un bloqueo", async () => {
    const { ana, pablo, id } = await setup();
    const lucia = await createPlayer("marta");
    await api().post(`/partidas/${id}/apuntarse`).set(bearer(lucia.token));
    await send(ana.token, id, "de ana");
    await send(pablo.token, id, "de pablo");
    await BloqueoModel.create({ blockerId: lucia.id, blockedId: pablo.id });

    expect(textos(await list(lucia.token, id))).toEqual(["de ana"]);
    expect(textos(await list(pablo.token, id))).toEqual(["de ana", "de pablo"]);
  });

  it("un mensaje retirado por moderación deja de mostrarse", async () => {
    const { ana, pablo, id } = await setup();
    const { body } = await send(ana.token, id, "ofensivo");
    await send(ana.token, id, "normal");
    await MensajeModel.updateOne({ _id: body.data.id }, { eliminado: true });

    expect(textos(await list(pablo.token, id))).toEqual(["normal"]);
  });

  it("un administrador puede leer el chat sin estar apuntado, pero no escribir", async () => {
    const { ana, lucia, id } = await setup();
    await send(ana.token, id, "hola");
    await UserModel.updateOne({ _id: lucia.id }, { role: ["user", "admin"] });

    expect(textos(await list(lucia.token, id))).toEqual(["hola"]);
    expect((await send(lucia.token, id, "soy admin")).status).toBe(403);
  });
});
