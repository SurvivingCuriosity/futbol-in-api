import { BloqueoModel } from "@/modules/Moderacion/bloqueo.model";
import { PartidaModel } from "@/modules/Partidas/partida.model";
import { UserModel } from "@/modules/User/user.model";
import { EstadoPartida, EstadoPartidaGuardado } from "futbol-in-core/enum";
import { describe, expect, it } from "vitest";
import {
  ALBA,
  api,
  bearer,
  createPlayer,
  createSpot,
  createVerifiedUser,
  MADRID,
  publishPartida,
  SALAMANCA,
} from "./helpers";

const MIN = 60_000;
const enMinutos = (n: number) => new Date(Date.now() + n * MIN).toISOString();
const post = (token: string, ruta: string) => api().post(ruta).set(bearer(token));
const feed = (token: string, query: Record<string, string>) =>
  api().get("/partidas").query(query).set(bearer(token));

describe("crear partida", () => {
  it("publica una partida inmediata con plazas y el creador como primer participante", async () => {
    const ana = await createPlayer("ana");
    const spot = await createSpot("Bar Manolo");

    const res = await publishPartida(ana.token, String(spot._id), {
      plazas: 3,
      nota: "  traed monedas ",
      nivel: "casual",
      posicionBuscada: "Portero",
    });

    expect(res.status).toBe(200);
    const p = res.body.data;
    expect(p.spot).toMatchObject({ nombre: "Bar Manolo", coords: SALAMANCA });
    expect(p.plazasBuscadas).toBe(3);
    expect(p.plazasMax).toBe(4);
    expect(p.numParticipantes).toBe(1);
    expect(p.participantes).toEqual([
      expect.objectContaining({ id: ana.id, name: "ana", rol: "creador" }),
    ]);
    expect(p.nota).toBe("traed monedas");
    expect(p.nivel).toBe("casual");
    expect(p.posicionBuscada).toBe("Portero");
    expect(p.estado).toBe(EstadoPartida.EN_CURSO);
    expect(p.viewer).toEqual({ esCreador: true, esParticipante: true, puedeApuntarse: false });
    // Inmediata: admite gente 90 min y termina a las 3 h
    const inicio = new Date(p.inicio).getTime();
    expect(new Date(p.cierreAt).getTime() - inicio).toBe(90 * MIN);
    expect(new Date(p.finAt).getTime() - inicio).toBe(180 * MIN);
  });

  it("'en 30 min' empieza media hora después, según el reloj del servidor", async () => {
    const ana = await createPlayer("ana");
    const spot = await createSpot();
    const antes = Date.now();

    const res = await publishPartida(ana.token, String(spot._id), { cuando: { tipo: "en_30" } });

    const inicio = new Date(res.body.data.inicio).getTime();
    expect(inicio).toBeGreaterThanOrEqual(antes + 30 * MIN);
    expect(inicio).toBeLessThan(antes + 31 * MIN);
    expect(res.body.data.estado).toBe(EstadoPartida.ABIERTA);
  });

  it("una partida abierta no tiene plazas concretas", async () => {
    const ana = await createPlayer("ana");
    const spot = await createSpot();

    const res = await publishPartida(ana.token, String(spot._id), { plazas: null });

    expect(res.body.data.plazasBuscadas).toBeNull();
    expect(res.body.data.plazasMax).toBe(30);
  });

  it("una programada cierra la inscripción 30 min después de empezar", async () => {
    const ana = await createPlayer("ana");
    const spot = await createSpot();
    const inicio = enMinutos(24 * 60);

    const res = await publishPartida(ana.token, String(spot._id), {
      cuando: { tipo: "programada", inicio },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.inicio).toBe(inicio);
    expect(new Date(res.body.data.cierreAt).getTime() - new Date(inicio).getTime()).toBe(30 * MIN);
  });

  it("rechaza programar para dentro de 5 minutos o de 8 días", async () => {
    const ana = await createPlayer("ana");
    const spot = await createSpot();
    const programar = (inicio: string) =>
      publishPartida(ana.token, String(spot._id), { cuando: { tipo: "programada", inicio } });

    const pronto = await programar(enMinutos(5));
    const tarde = await programar(enMinutos(8 * 24 * 60));

    expect(pronto.status).toBe(400);
    expect(pronto.body.error.code).toBe("INICIO_DEMASIADO_PRONTO");
    expect(tarde.status).toBe(400);
    expect(tarde.body.error.code).toBe("INICIO_DEMASIADO_TARDE");
  });

  it("exige haber aceptado las normas", async () => {
    const sinNormas = await createVerifiedUser();
    const spot = await createSpot();

    const res = await publishPartida(sinNormas.token, String(spot._id));

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("NORMAS_NO_ACEPTADAS");
  });

  it("devuelve 404 si el futbolín no existe", async () => {
    const ana = await createPlayer("ana");
    const res = await publishPartida(ana.token, "64b7f0c2a1b2c3d4e5f60718");
    expect(res.status).toBe(404);
  });

  it("no permite más de 2 partidas activas a la vez, ni lanzándolas en paralelo", async () => {
    const ana = await createPlayer("ana");
    const spot = await createSpot();

    const respuestas = await Promise.all(
      Array.from({ length: 5 }, () => publishPartida(ana.token, String(spot._id)))
    );

    expect(respuestas.filter((r) => r.status === 200)).toHaveLength(2);
    const rechazadas = respuestas.filter((r) => r.status !== 200);
    expect(rechazadas.every((r) => r.body.error.code === "LIMITE_PARTIDAS_ACTIVAS")).toBe(true);
    expect(await PartidaModel.countDocuments()).toBe(2);
  });

  it("al cancelar una, se libera hueco para crear otra", async () => {
    const ana = await createPlayer("ana");
    const spot = await createSpot();
    const primera = await publishPartida(ana.token, String(spot._id));
    await publishPartida(ana.token, String(spot._id));

    await post(ana.token, `/partidas/${primera.body.data.id}/cancelar`);
    const tercera = await publishPartida(ana.token, String(spot._id));

    expect(tercera.status).toBe(200);
  });
});

describe("apuntarse", () => {
  it("entra al instante y deja de poder apuntarse otra vez", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id), { plazas: 2 })).body.data;

    const res = await post(pablo.token, `/partidas/${id}/apuntarse`);

    expect(res.status).toBe(200);
    expect(res.body.data.numParticipantes).toBe(2);
    expect(res.body.data.participantes.map((p: { name: string }) => p.name)).toEqual(["ana", "pablo"]);
    expect(res.body.data.viewer).toEqual({ esCreador: false, esParticipante: true, puedeApuntarse: false });

    const repetido = await post(pablo.token, `/partidas/${id}/apuntarse`);
    expect(repetido.status).toBe(409);
    expect(repetido.body.error.code).toBe("YA_APUNTADO");
  });

  it("con 12 personas intentando entrar a la vez en 2 plazas, entran exactamente 2", async () => {
    const ana = await createPlayer("ana");
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id), { plazas: 2 })).body.data;
    const aspirantes = [];
    for (let i = 0; i < 12; i++) aspirantes.push(await createPlayer(`jugador${i}`));

    const respuestas = await Promise.all(
      aspirantes.map((j) => post(j.token, `/partidas/${id}/apuntarse`))
    );

    expect(respuestas.filter((r) => r.status === 200)).toHaveLength(2);
    const rechazadas = respuestas.filter((r) => r.status !== 200);
    expect(rechazadas).toHaveLength(10);
    expect(rechazadas.every((r) => r.body.error.code === "PARTIDA_COMPLETA")).toBe(true);

    const enDb = await PartidaModel.findById(id).lean();
    expect(enDb?.numParticipantes).toBe(3);
    expect(enDb?.participantes).toHaveLength(3);
  });

  it("una partida completa se muestra como completa y no admite a nadie", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const lucia = await createPlayer("lucia");
    const spot = await createSpot();
    const { id } = (
      await publishPartida(ana.token, String(spot._id), { plazas: 1, cuando: { tipo: "en_30" } })
    ).body.data;
    await post(pablo.token, `/partidas/${id}/apuntarse`);

    const detalle = await api().get(`/partidas/${id}`).set(bearer(lucia.token));
    expect(detalle.body.data.estado).toBe(EstadoPartida.COMPLETA);
    expect(detalle.body.data.viewer.puedeApuntarse).toBe(false);
  });

  it("no admite gente una vez pasado el cierre de inscripción", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;
    await PartidaModel.updateOne({ _id: id }, { cierreAt: new Date(Date.now() - MIN) });

    const res = await post(pablo.token, `/partidas/${id}/apuntarse`);

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe("PARTIDA_CERRADA");
  });

  it("no se puede apuntar una cuenta sin email verificado", async () => {
    const ana = await createPlayer("ana");
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id))).body.data;
    const registro = await api()
      .post("/auth/register")
      .send({ email: "nuevo@example.com", username: "nuevo", password: "secreta123" });

    const res = await post(registro.body.data.token, `/partidas/${id}/apuntarse`);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CUENTA_INCOMPLETA");
  });
});

describe("salir, expulsar y cancelar", () => {
  const partidaWithPablo = async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const spot = await createSpot();
    const { id } = (await publishPartida(ana.token, String(spot._id), { plazas: 1 })).body.data;
    await post(pablo.token, `/partidas/${id}/apuntarse`);
    return { ana, pablo, id };
  };

  it("al salir un jugador se libera su plaza", async () => {
    const { pablo, id } = await partidaWithPablo();
    const lucia = await createPlayer("lucia");

    const salida = await post(pablo.token, `/partidas/${id}/salir`);
    expect(salida.status).toBe(200);
    expect(salida.body.data.numParticipantes).toBe(1);

    const entrada = await post(lucia.token, `/partidas/${id}/apuntarse`);
    expect(entrada.status).toBe(200);
  });

  it("el creador no puede salir de su propia partida", async () => {
    const { ana, id } = await partidaWithPablo();

    const res = await post(ana.token, `/partidas/${id}/salir`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("CREADOR_NO_PUEDE_SALIR");
  });

  it("el creador puede expulsar, y el expulsado no puede volver", async () => {
    const { ana, pablo, id } = await partidaWithPablo();

    const res = await api()
      .delete(`/partidas/${id}/participantes/${pablo.id}`)
      .set(bearer(ana.token));
    expect(res.status).toBe(200);
    expect(res.body.data.numParticipantes).toBe(1);

    const vuelta = await post(pablo.token, `/partidas/${id}/apuntarse`);
    expect(vuelta.status).toBe(403);
    expect(vuelta.body.error.code).toBe("EXPULSADO");
  });

  it("un jugador no puede expulsar a otro", async () => {
    const { ana, pablo, id } = await partidaWithPablo();

    const res = await api()
      .delete(`/partidas/${id}/participantes/${ana.id}`)
      .set(bearer(pablo.token));

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("NO_ES_CREADOR");
  });

  it("solo el creador puede cancelar, y una cancelada ya no admite gente", async () => {
    const { ana, pablo, id } = await partidaWithPablo();
    const lucia = await createPlayer("lucia");

    const intento = await post(pablo.token, `/partidas/${id}/cancelar`);
    expect(intento.status).toBe(403);

    const cancelada = await post(ana.token, `/partidas/${id}/cancelar`);
    expect(cancelada.status).toBe(200);
    expect(cancelada.body.data.estado).toBe(EstadoPartida.CANCELADA);

    const entrada = await post(lucia.token, `/partidas/${id}/apuntarse`);
    expect(entrada.status).toBe(410);
  });

  it("un administrador puede cancelar la partida de otro", async () => {
    const { id } = await partidaWithPablo();
    const admin = await createPlayer("admin");
    await UserModel.updateOne({ _id: admin.id }, { role: ["user", "admin"] });

    const res = await post(admin.token, `/partidas/${id}/cancelar`);

    expect(res.status).toBe(200);
    expect(res.body.data.estadoGuardado).toBe(EstadoPartidaGuardado.CANCELADA);
  });
});

describe("listado de partidas", () => {
  it("por zona muestra solo las que caen dentro del radio del usuario", async () => {
    const ana = await createPlayer("ana");
    const cerca = await createSpot("Centro", SALAMANCA);
    const medio = await createSpot("Alba", ALBA);
    const lejos = await createSpot("Madrid", MADRID);
    await publishPartida(ana.token, String(cerca._id));
    await publishPartida(ana.token, String(medio._id));
    const otra = await createPlayer("otra");
    await publishPartida(otra.token, String(lejos._id));

    const radio15 = await createPlayer("quince", { ...SALAMANCA, radioKm: 15 });
    const radio30 = await createPlayer("treinta", { ...SALAMANCA, radioKm: 30 });

    const nombres = async (token: string) =>
      (await feed(token, { ambito: "zona" })).body.data.map(
        (p: { spot: { nombre: string } }) => p.spot.nombre
      );

    expect(await nombres(radio15.token)).toEqual(["Centro"]);
    expect((await nombres(radio30.token)).sort()).toEqual(["Alba", "Centro"]);
  });

  it("por zona, sin zona configurada, responde SIN_ZONA", async () => {
    const ana = await createPlayer("ana");
    const res = await feed(ana.token, { ambito: "zona" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("SIN_ZONA");
  });

  it("alrededor de un punto y por futbolín concreto", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const salamanca = await createSpot("Centro", SALAMANCA);
    const madrid = await createSpot("Madrid", MADRID);
    await publishPartida(ana.token, String(salamanca._id));
    await publishPartida(ana.token, String(madrid._id));

    const punto = await feed(pablo.token, {
      ambito: "punto",
      lat: String(MADRID.lat),
      lng: String(MADRID.lng),
      radioKm: "5",
    });
    const porSpot = await feed(pablo.token, { ambito: "spot", spotId: String(salamanca._id) });

    expect(punto.body.data.map((p: { spot: { nombre: string } }) => p.spot.nombre)).toEqual(["Madrid"]);
    expect(porSpot.body.data).toHaveLength(1);
    expect(porSpot.body.data[0].viewer.puedeApuntarse).toBe(true);
  });

  it("no muestra canceladas ni las que ya pasaron su hora de fin", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const lucia = await createPlayer("lucia", SALAMANCA);
    const spot = await createSpot();
    const cancelada = (await publishPartida(ana.token, String(spot._id))).body.data.id;
    const caducada = (await publishPartida(pablo.token, String(spot._id))).body.data.id;
    await post(ana.token, `/partidas/${cancelada}/cancelar`);
    // Sigue guardada como activa (la tarea programada aún no ha pasado)
    await PartidaModel.updateOne({ _id: caducada }, { finAt: new Date(Date.now() - MIN) });

    const res = await feed(lucia.token, { ambito: "zona" });
    expect(res.body.data).toEqual([]);

    const detalle = await api().get(`/partidas/${caducada}`).set(bearer(lucia.token));
    expect(detalle.body.data.estado).toBe(EstadoPartida.FINALIZADA);
  });

  it("'mías' separa las activas del historial", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const spot = await createSpot();
    const vieja = (await publishPartida(ana.token, String(spot._id))).body.data.id;
    const actual = (await publishPartida(ana.token, String(spot._id))).body.data.id;
    await post(pablo.token, `/partidas/${vieja}/apuntarse`);
    await post(pablo.token, `/partidas/${actual}/apuntarse`);
    await post(ana.token, `/partidas/${vieja}/cancelar`);

    const activas = await feed(pablo.token, { ambito: "mias" });
    const historial = await feed(pablo.token, { ambito: "mias", estado: "historial" });

    expect(activas.body.data.map((p: { id: string }) => p.id)).toEqual([actual]);
    expect(historial.body.data.map((p: { id: string }) => p.id)).toEqual([vieja]);
  });
});

describe("usuarios bloqueados", () => {
  it("ninguno de los dos ve ni puede entrar en las partidas del otro", async () => {
    const ana = await createPlayer("ana", SALAMANCA);
    const pablo = await createPlayer("pablo", SALAMANCA);
    const spot = await createSpot();
    const deAna = (await publishPartida(ana.token, String(spot._id))).body.data.id;
    const dePablo = (await publishPartida(pablo.token, String(spot._id))).body.data.id;
    await BloqueoModel.create({ blockerId: ana.id, blockedId: pablo.id });

    const feedPablo = await feed(pablo.token, { ambito: "zona" });
    const feedAna = await feed(ana.token, { ambito: "zona" });
    expect(feedPablo.body.data.map((p: { id: string }) => p.id)).toEqual([dePablo]);
    expect(feedAna.body.data.map((p: { id: string }) => p.id)).toEqual([deAna]);

    const detalle = await api().get(`/partidas/${deAna}`).set(bearer(pablo.token));
    expect(detalle.status).toBe(404);
    const entrada = await post(pablo.token, `/partidas/${deAna}/apuntarse`);
    expect(entrada.status).toBe(404);
  });
});

describe("GET /partidas/config", () => {
  it("devuelve los límites que aplica el servidor", async () => {
    const ana = await createPlayer("ana");
    const res = await api().get("/partidas/config").set(bearer(ana.token));
    expect(res.body.data).toMatchObject({
      radiosKm: [5, 15, 30, 50],
      radioDefaultKm: 15,
      notaMax: 140,
      maxPartidasActivas: 2,
    });
  });
});
