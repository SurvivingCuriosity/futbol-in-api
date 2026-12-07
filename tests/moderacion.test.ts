import { DispositivoModel } from "@/modules/Dispositivos/dispositivo.model";
import { BloqueoModel } from "@/modules/Moderacion/bloqueo.model";
import { ReporteModel } from "@/modules/Moderacion/reporte.model";
import { MensajeModel } from "@/modules/Partidas/mensaje.model";
import { PartidaModel } from "@/modules/Partidas/partida.model";
import { UserModel } from "@/modules/User/user.model";
import { EstadoPartidaGuardado } from "futbol-in-core/enum";
import { describe, expect, it } from "vitest";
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

type Player = Awaited<ReturnType<typeof createPlayer>>;
const post = (token: string, ruta: string, body?: object) =>
  api().post(ruta).set(bearer(token)).send(body);
const report = (token: string, targetType: string, targetId: string, extra: object = {}) =>
  post(token, "/reportes", { targetType, targetId, motivo: "ofensivo", ...extra });

/** Da rol de administrador y devuelve un token nuevo que ya lo incluye */
const makeAdmin = async (player: Player) => {
  await UserModel.updateOne({ _id: player.id }, { role: ["user", "admin"] });
  const login = await api()
    .post("/auth/login")
    .send({ email: player.email, password: player.password });
  return { ...player, token: login.body.data.token as string };
};

let seq = 0;
const sendMessage = async (token: string, partidaId: string, texto: string) =>
  (await post(token, `/partidas/${partidaId}/mensajes`, { texto, clientId: `m-${++seq}` })).body
    .data.id as string;

/** Partida de ana con pablo apuntado */
const setup = async () => {
  const ana = await createPlayer("ana");
  const pablo = await createPlayer("pablo");
  const spot = await createSpot("Bar Manolo");
  const { id } = (
    await publishPartida(ana.token, String(spot._id), { nota: "solo gente seria" })
  ).body.data;
  await post(pablo.token, `/partidas/${id}/apuntarse`);
  return { ana, pablo, id, spotId: String(spot._id) };
};

describe("reportar", () => {
  it("guarda el reporte de una partida con una copia de su nota", async () => {
    const { ana, pablo, id } = await setup();

    const res = await report(pablo.token, "partida", id, { texto: "  lenguaje ofensivo " });

    expect(res.status).toBe(200);
    const doc = await ReporteModel.findOne().lean();
    expect(doc).toMatchObject({
      targetType: "partida",
      motivo: "ofensivo",
      texto: "lenguaje ofensivo",
      snapshot: "solo gente seria",
      estado: "pendiente",
    });
    expect(String(doc?.reporterId)).toBe(pablo.id);
    expect(String(doc?.targetUserId)).toBe(ana.id);
  });

  it("guarda el reporte de un mensaje con una copia de su texto", async () => {
    const { ana, pablo, id } = await setup();
    const mensajeId = await sendMessage(ana.token, id, "eres un paquete");

    await report(pablo.token, "mensaje", mensajeId);

    const doc = await ReporteModel.findOne().lean();
    expect(doc?.snapshot).toBe("eres un paquete");
    expect(String(doc?.targetUserId)).toBe(ana.id);
    expect(String(doc?.partidaId)).toBe(id);
  });

  it("no se puede reportar un mensaje de un chat en el que no participas", async () => {
    const { ana, id } = await setup();
    const lucia = await createPlayer("lucia");
    const mensajeId = await sendMessage(ana.token, id, "hola");

    const res = await report(lucia.token, "mensaje", mensajeId);

    expect(res.status).toBe(404);
    expect(await ReporteModel.countDocuments()).toBe(0);
  });

  it("reportar dos veces lo mismo no crea un segundo reporte", async () => {
    const { pablo, id } = await setup();

    expect((await report(pablo.token, "partida", id)).status).toBe(200);
    expect((await report(pablo.token, "partida", id)).status).toBe(200);

    expect(await ReporteModel.countDocuments()).toBe(1);
  });

  it("no puedes reportarte a ti mismo ni reportar algo que no existe", async () => {
    const { ana, id } = await setup();

    const propio = await report(ana.token, "partida", id);
    const usuarioPropio = await report(ana.token, "usuario", ana.id);
    const inexistente = await report(ana.token, "usuario", "64b7f0c2a1b2c3d4e5f60718");

    expect(propio.status).toBe(400);
    expect(usuarioPropio.status).toBe(400);
    expect(inexistente.status).toBe(404);
  });

  it("limita a 10 reportes al día por usuario", async () => {
    const { pablo } = await setup();
    for (let i = 0; i < 10; i++) {
      const otro = await createPlayer(`reportado${i}`);
      expect((await report(pablo.token, "usuario", otro.id)).status).toBe(200);
    }
    const uno = await createPlayer("unomas");

    const res = await report(pablo.token, "usuario", uno.id);

    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe("LIMITE_REPORTES");
  });

  it("tres usuarios distintos reportando una partida la ocultan hasta que se revise", async () => {
    const { ana, pablo, id, spotId } = await setup();
    const lucia = await createPlayer("lucia", SALAMANCA);
    const marta = await createPlayer("marta", SALAMANCA);
    const visibles = async () =>
      (await api().get("/partidas").query({ ambito: "spot", spotId }).set(bearer(marta.token))).body
        .data.length;

    await report(pablo.token, "partida", id);
    await report(lucia.token, "partida", id);
    expect(await visibles()).toBe(1);

    await report(marta.token, "partida", id);

    expect(await visibles()).toBe(0);
    expect((await api().get(`/partidas/${id}`).set(bearer(marta.token))).status).toBe(404);
    // Quien ya estaba dentro la sigue viendo
    expect((await api().get(`/partidas/${id}`).set(bearer(ana.token))).status).toBe(200);
  });

  it("tres reportes sobre un mensaje lo retiran del chat", async () => {
    const { ana, pablo, id } = await setup();
    const lucia = await createPlayer("lucia");
    const marta = await createPlayer("marta");
    await post(lucia.token, `/partidas/${id}/apuntarse`);
    await post(marta.token, `/partidas/${id}/apuntarse`);
    const mensajeId = await sendMessage(ana.token, id, "insulto");

    for (const p of [pablo, lucia, marta]) await report(p.token, "mensaje", mensajeId);

    const chat = await api().get(`/partidas/${id}/mensajes`).set(bearer(pablo.token));
    expect(chat.body.data.mensajes).toEqual([]);
  });
});

describe("bloquear usuarios", () => {
  it("bloquear, listar y desbloquear", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");

    expect((await post(ana.token, `/bloqueos/${pablo.id}`)).status).toBe(200);
    expect((await post(ana.token, `/bloqueos/${pablo.id}`)).status).toBe(200);
    expect(await BloqueoModel.countDocuments()).toBe(1);

    const lista = await api().get("/bloqueos").set(bearer(ana.token));
    expect(lista.body.data).toEqual([{ id: pablo.id, name: "pablo", imagen: null }]);
    // Pablo no ve a Ana en su lista: él no la ha bloqueado
    expect((await api().get("/bloqueos").set(bearer(pablo.token))).body.data).toEqual([]);

    await api().delete(`/bloqueos/${pablo.id}`).set(bearer(ana.token));
    expect((await api().get("/bloqueos").set(bearer(ana.token))).body.data).toEqual([]);
  });

  it("al bloquear, cada uno sale de las partidas activas del otro", async () => {
    const { ana, pablo, id, spotId } = await setup();
    const dePablo = (await publishPartida(pablo.token, spotId)).body.data.id;
    await post(ana.token, `/partidas/${dePablo}/apuntarse`);

    await post(ana.token, `/bloqueos/${pablo.id}`);

    const deAna = await PartidaModel.findById(id).lean();
    const laDePablo = await PartidaModel.findById(dePablo).lean();
    expect(deAna?.participantes.map((p) => String(p.userId))).toEqual([ana.id]);
    expect(deAna?.numParticipantes).toBe(1);
    expect(laDePablo?.participantes.map((p) => String(p.userId))).toEqual([pablo.id]);
    expect(laDePablo?.numParticipantes).toBe(1);
  });

  it("tras desbloquear vuelven a verse", async () => {
    const { ana, pablo, id } = await setup();
    await post(ana.token, `/bloqueos/${pablo.id}`);
    expect((await api().get(`/partidas/${id}`).set(bearer(pablo.token))).status).toBe(404);

    await api().delete(`/bloqueos/${pablo.id}`).set(bearer(ana.token));

    expect((await api().get(`/partidas/${id}`).set(bearer(pablo.token))).status).toBe(200);
  });

  it("no puedes bloquearte a ti mismo ni a alguien que no existe", async () => {
    const ana = await createPlayer("ana");

    expect((await post(ana.token, `/bloqueos/${ana.id}`)).status).toBe(400);
    expect((await post(ana.token, "/bloqueos/64b7f0c2a1b2c3d4e5f60718")).status).toBe(404);
  });
});

describe("panel de administración", () => {
  const patch = (token: string, reporteId: string, body: object) =>
    api().patch(`/admin/reportes/${reporteId}`).set(bearer(token)).send(body);

  it("solo los administradores pueden ver y resolver reportes", async () => {
    const { pablo, id } = await setup();
    await report(pablo.token, "partida", id);
    const reporteId = String((await ReporteModel.findOne().lean())!._id);

    const lista = await api().get("/admin/reportes").set(bearer(pablo.token));
    const resolver = await patch(pablo.token, reporteId, { accion: "descartar" });
    const suspender = await post(pablo.token, `/admin/usuarios/${pablo.id}/suspension`, { motivo: "x" });

    expect([lista.status, resolver.status, suspender.status]).toEqual([403, 403, 403]);
    expect((await api().get("/admin/reportes")).status).toBe(401);
  });

  it("lista los reportes pendientes con el contexto necesario para decidir", async () => {
    const { ana, pablo, id } = await setup();
    const admin = await makeAdmin(await createPlayer("admin"));
    const mensajeId = await sendMessage(ana.token, id, "eres un paquete");
    await report(pablo.token, "mensaje", mensajeId, { motivo: "acoso", texto: "me insulta" });

    const res = await api().get("/admin/reportes").set(bearer(admin.token));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      expect.objectContaining({
        reporterName: "pablo",
        targetType: "mensaje",
        targetUserId: ana.id,
        targetUserName: "ana",
        targetUserSuspendido: false,
        partidaId: id,
        motivo: "acoso",
        texto: "me insulta",
        snapshot: "eres un paquete",
        estado: "pendiente",
      }),
    ]);
  });

  it("descartar vuelve a mostrar lo que se había ocultado y cierra todos los reportes sobre ello", async () => {
    const { pablo, id } = await setup();
    const admin = await makeAdmin(await createPlayer("admin"));
    const lucia = await createPlayer("lucia");
    const marta = await createPlayer("marta");
    for (const p of [pablo, lucia, marta]) await report(p.token, "partida", id);
    expect((await PartidaModel.findById(id).lean())?.oculta).toBe(true);
    const reporteId = String((await ReporteModel.findOne().lean())!._id);

    const res = await patch(admin.token, reporteId, { accion: "descartar", nota: "sin motivo" });

    expect(res.status).toBe(200);
    expect(res.body.data.estado).toBe("descartado");
    expect((await PartidaModel.findById(id).lean())?.oculta).toBe(false);
    expect(await ReporteModel.countDocuments({ estado: "pendiente" })).toBe(0);
    expect(await ReporteModel.countDocuments({ estado: "descartado" })).toBe(3);
    // Ya resuelto: no se puede volver a resolver
    expect((await patch(admin.token, reporteId, { accion: "suspender" })).status).toBe(409);
  });

  it("eliminar contenido retira el mensaje reportado", async () => {
    const { ana, pablo, id } = await setup();
    const admin = await makeAdmin(await createPlayer("admin"));
    const mensajeId = await sendMessage(ana.token, id, "insulto");
    await sendMessage(ana.token, id, "normal");
    await report(pablo.token, "mensaje", mensajeId);
    const reporteId = String((await ReporteModel.findOne().lean())!._id);

    const res = await patch(admin.token, reporteId, { accion: "eliminar_contenido" });

    expect(res.body.data.estado).toBe("resuelto");
    expect((await MensajeModel.findById(mensajeId).lean())?.eliminado).toBe(true);
    const chat = await api().get(`/partidas/${id}/mensajes`).set(bearer(pablo.token));
    expect(chat.body.data.mensajes.map((m: { texto: string }) => m.texto)).toEqual(["normal"]);
    // El autor no queda suspendido
    expect((await UserModel.findById(ana.id).lean())?.suspendido).toBe(false);
  });

  it("eliminar contenido cancela la partida reportada", async () => {
    const { pablo, id } = await setup();
    const admin = await makeAdmin(await createPlayer("admin"));
    await report(pablo.token, "partida", id);
    const reporteId = String((await ReporteModel.findOne().lean())!._id);

    await patch(admin.token, reporteId, { accion: "eliminar_contenido" });

    const partida = await PartidaModel.findById(id).lean();
    expect(partida?.estado).toBe(EstadoPartidaGuardado.CANCELADA);
    expect(partida?.oculta).toBe(true);
  });

  it("un reporte sobre un usuario no admite 'eliminar contenido'", async () => {
    const { ana, pablo } = await setup();
    const admin = await makeAdmin(await createPlayer("admin"));
    await report(pablo.token, "usuario", ana.id);
    const reporteId = String((await ReporteModel.findOne().lean())!._id);

    const res = await patch(admin.token, reporteId, { accion: "eliminar_contenido" });

    expect(res.status).toBe(400);
    expect((await ReporteModel.findById(reporteId).lean())?.estado).toBe("pendiente");
  });

  it("suspender desde un reporte retira el contenido y suspende a su autor", async () => {
    const { ana, pablo, id } = await setup();
    const admin = await makeAdmin(await createPlayer("admin"));
    const mensajeId = await sendMessage(ana.token, id, "amenaza");
    await report(pablo.token, "mensaje", mensajeId);
    const reporteId = String((await ReporteModel.findOne().lean())!._id);

    const res = await patch(admin.token, reporteId, { accion: "suspender", nota: "amenazas" });

    expect(res.body.data).toMatchObject({ estado: "resuelto", targetUserSuspendido: true });
    const suspendida = await UserModel.findById(ana.id).lean();
    expect(suspendida?.suspendido).toBe(true);
    expect(suspendida?.suspension?.motivo).toBe("amenazas");
    expect((await MensajeModel.findById(mensajeId).lean())?.eliminado).toBe(true);
  });
});

describe("suspender una cuenta", () => {
  it("corta el acceso de inmediato, cancela sus partidas, la saca de las ajenas y avisa", async () => {
    const { ana, pablo, id, spotId } = await setup();
    const admin = await makeAdmin(await createPlayer("admin"));
    const dePablo = (await publishPartida(pablo.token, spotId)).body.data.id;
    await post(ana.token, `/partidas/${dePablo}/apuntarse`);
    await registerDevice(ana);
    const tokenPablo = await registerDevice(pablo);
    await clearPushes();

    const res = await post(admin.token, `/admin/usuarios/${ana.id}/suspension`, {
      motivo: "insultos reiterados",
    });

    expect(res.status).toBe(200);
    // Su partida queda cancelada y se avisa a quien estaba apuntado
    expect((await PartidaModel.findById(id).lean())?.estado).toBe(EstadoPartidaGuardado.CANCELADA);
    expect(await sentPushes()).toEqual([
      expect.objectContaining({
        to: tokenPablo,
        title: "Partida cancelada",
        body: "Un administrador ha cancelado la partida en Bar Manolo",
      }),
    ]);
    // Sale de la partida de pablo
    const ajena = await PartidaModel.findById(dePablo).lean();
    expect(ajena?.participantes.map((p) => String(p.userId))).toEqual([pablo.id]);
    expect(ajena?.numParticipantes).toBe(1);
    // Deja de recibir avisos y su sesión ya abierta deja de servir
    expect(await DispositivoModel.countDocuments({ userId: ana.id })).toBe(0);
    const intento = await publishPartida(ana.token, spotId);
    expect(intento.status).toBe(403);
    expect(intento.body.error.code).toBe("CUENTA_SUSPENDIDA");
    const login = await api().post("/auth/login").send({ email: ana.email, password: ana.password });
    expect(login.status).toBe(403);
  });

  it("al reactivarla vuelve a poder entrar y jugar", async () => {
    const { ana, spotId } = await setup();
    const admin = await makeAdmin(await createPlayer("admin"));
    await post(admin.token, `/admin/usuarios/${ana.id}/suspension`, { motivo: "x" });

    const res = await api().delete(`/admin/usuarios/${ana.id}/suspension`).set(bearer(admin.token));

    expect(res.status).toBe(200);
    expect((await publishPartida(ana.token, spotId)).status).toBe(200);
    expect((await UserModel.findById(ana.id).lean())?.suspension?.motivo).toBeUndefined();
  });

  it("no se puede suspender a un administrador ni a uno mismo", async () => {
    const admin = await makeAdmin(await createPlayer("admin"));
    const otroAdmin = await makeAdmin(await createPlayer("otroadmin"));

    const aOtro = await post(admin.token, `/admin/usuarios/${otroAdmin.id}/suspension`, { motivo: "x" });
    const aSiMismo = await post(admin.token, `/admin/usuarios/${admin.id}/suspension`, { motivo: "x" });

    expect(aOtro.status).toBe(403);
    expect(aSiMismo.status).toBe(400);
  });

  it("exige indicar el motivo", async () => {
    const { ana } = await setup();
    const admin = await makeAdmin(await createPlayer("admin"));

    const res = await post(admin.token, `/admin/usuarios/${ana.id}/suspension`, { motivo: "  " });

    expect(res.status).toBe(400);
  });
});

describe("eliminar la cuenta", () => {
  it("cancela sus partidas avisando, la saca de las ajenas y borra dispositivos y bloqueos", async () => {
    const { ana, pablo, id, spotId } = await setup();
    const lucia = await createPlayer("lucia");
    const dePablo = (await publishPartida(pablo.token, spotId)).body.data.id;
    await post(ana.token, `/partidas/${dePablo}/apuntarse`);
    await registerDevice(ana);
    const tokenPablo = await registerDevice(pablo);
    await post(ana.token, `/bloqueos/${lucia.id}`);
    await post(lucia.token, `/bloqueos/${ana.id}`);
    await clearPushes();

    const res = await api().delete("/user/eliminar").set(bearer(ana.token));

    expect(res.status).toBe(200);
    expect(await UserModel.findById(ana.id)).toBeNull();
    expect((await PartidaModel.findById(id).lean())?.estado).toBe(EstadoPartidaGuardado.CANCELADA);
    expect(await sentPushes()).toEqual([
      expect.objectContaining({
        to: tokenPablo,
        body: "ana ha cancelado la partida en Bar Manolo",
      }),
    ]);
    const ajena = await PartidaModel.findById(dePablo).lean();
    expect(ajena?.participantes.map((p) => String(p.userId))).toEqual([pablo.id]);
    expect(await DispositivoModel.countDocuments({ userId: ana.id })).toBe(0);
    expect(await BloqueoModel.countDocuments()).toBe(0);
  });

  it("su sesión deja de servir para las funciones de partidas", async () => {
    const { ana, spotId } = await setup();
    await api().delete("/user/eliminar").set(bearer(ana.token));

    const res = await publishPartida(ana.token, spotId);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("CUENTA_INEXISTENTE");
  });
});

describe("inicio de sesión con Google", () => {
  it("un token que Google no valida devuelve 401, no un error interno", async () => {
    const res = await api().post("/auth/google").send({ idToken: "token-inventado-1234567890" });

    expect(res.status).toBe(401);
    expect(res.body.message).toBe("No se pudo verificar la cuenta de Google");
  });
});
