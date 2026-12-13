import { verifyGoogleIdToken } from "@/infra/oidc.service";
import { PartidoTorneoModel } from "@/modules/Torneos/torneo.models";
import { UserModel } from "@/modules/User/user.model";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, bearer, clearPushes, createPlayer, createSpot, registerDevice, sentPushes } from "./helpers";

vi.mock("@/infra/oidc.service", () => ({ verifyGoogleIdToken: vi.fn() }));
// El almacenamiento falla cuando un test lo pide (credenciales caducadas, servicio caído)
const almacenamiento = vi.hoisted(() => ({ falla: false }));
afterEach(() => {
  almacenamiento.falla = false;
});
vi.mock("@/infra/gcp_storage.service", () => ({
  bucket: { file: () => ({ save: vi.fn(async () => {
        if (almacenamiento.falla) throw Object.assign(new Error("invalid_grant"), { status: 400 });
      }), delete: vi.fn() }) },
  getAvatarUrl: async (ruta?: string | null) => (ruta ? `https://cdn.test/${ruta}` : null),
  getSignedReadUrl: async (ruta: string) => `https://cdn.test/${ruta}`,
}));

type Jugador = Awaited<ReturnType<typeof createPlayer>>;
const GANA_A = [{ a: 7, b: 3 }];
const GANA_B = [{ a: 2, b: 7 }];

/** Cuenta autorizada a crear torneos durante la beta cerrada */
const organizador = async (username = "orga") => {
  const jugador = await createPlayer(username);
  await UserModel.updateOne({ _id: jugador.id }, { $set: { "torneos.crear": true } });
  return jugador;
};

const BASE = {
  tipo: "bar",
  nombre: "Torneo del Bar Pepe",
  fecha: "2027-01-10T17:00:00.000Z",
  visibilidad: "publico",
  inscripcion: { modo: "contrasena", password: "futbolin" },
  numMesas: 1,
  categoria: { formato: "eliminatoria", formatoCuadro: { golesPorJuego: 7, mejorDe: 1 } },
};
const crearTorneo = (de: Jugador, cambios: Record<string, unknown> = {}) =>
  api().post("/torneos").set(bearer(de.token)).send({ ...BASE, ...cambios });
const post = (de: Jugador, ruta: string, cuerpo: Record<string, unknown> = {}) =>
  api().post(ruta).set(bearer(de.token)).send(cuerpo);
const ver = async (de: Jugador, id: string) =>
  (await api().get(`/torneos/${id}`).set(bearer(de.token))).body.data;

/** Dos jugadores con un equipo activo */
const equipo = async (a: string, b: string) => {
  const uno = await createPlayer(a);
  const dos = await createPlayer(b);
  const creado = await post(uno, "/equipos", { nombre: `${a}-${b}`, color: "#E5484D", companero: b });
  await post(dos, `/equipos/${creado.body.data.id}/aceptar`);
  return { uno, dos, equipoId: creado.body.data.id as string };
};

/** Torneo con `n` parejas sin cuenta, cabezas de serie 1..n en orden de alta */
const torneoManual = async (n: number, cambios: Record<string, unknown> = {}) => {
  const orga = await organizador();
  const id = (await crearTorneo(orga, cambios)).body.data.id as string;
  const parejas: string[] = [];
  for (let i = 1; i <= n; i++) {
    const res = await post(orga, `/torneos/${id}/parejas/manual`, {
      nombre: `Pareja ${i}`,
      jugadores: [`J${i}a`, `J${i}b`],
    });
    parejas.push(res.body.data.id);
    await api()
      .patch(`/torneos/${id}/parejas/${res.body.data.id}`)
      .set(bearer(orga.token))
      .send({ cabezaDeSerie: i });
  }
  return { orga, id, parejas };
};
const partido = (t: any, clave: string) => t.partidos.find((p: any) => p.clave === clave);
const resultado = (de: Jugador, id: string, t: any, clave: string, juegos = GANA_A) =>
  post(de, `/torneos/${id}/partidos/${partido(t, clave).id}/resultado`, { juegos });

describe("POST /torneos", () => {
  it("en la beta cerrada solo crean torneos las cuentas autorizadas", async () => {
    const ana = await createPlayer("ana");
    const res = await crearTorneo(ana);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("TORNEOS_BETA_CERRADA");
  });

  it("crea un torneo de bar abierto a inscripciones, con sus mesas y su categoría", async () => {
    const orga = await organizador();
    const res = await crearTorneo(orga, { numMesas: 2 });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      nombre: "Torneo del Bar Pepe",
      tipo: "bar",
      estado: "inscripcion",
      inscripcionAbierta: true,
      miRol: "creador",
      mesas: [{ numero: 1 }, { numero: 2 }],
      categorias: [{ formato: "eliminatoria", fase: "inscripcion" }],
      parejas: [],
      partidos: [],
    });
    expect(JSON.stringify(res.body.data)).not.toContain("futbolin");
  });

  it.each([
    ["tiene más mesas de las permitidas en un torneo de bar", { numMesas: 5 }],
    ["pide contraseña pero no la da", { inscripcion: { modo: "contrasena" } }],
    ["es por grupos y no dice cuántos", { categoria: { ...BASE.categoria, formato: "grupos_eliminatoria" } }],
  ])("rechaza con 400 si %s", async (_, cambios) => {
    const orga = await organizador();
    expect((await crearTorneo(orga, cambios)).status).toBe(400);
  });

  it("un torneo grande necesita un permiso aparte", async () => {
    const orga = await organizador();
    const res = await crearTorneo(orga, { tipo: "grande" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("TORNEO_GRANDE_NO_PERMITIDO");
  });
});

describe("inscripción", () => {
  it("un equipo activo se apunta con la contraseña del torneo", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id;
    const { uno, dos, equipoId } = await equipo("ana", "pablo");

    const mal = await post(uno, `/torneos/${id}/parejas`, { equipoId, password: "otra" });
    const bien = await post(dos, `/torneos/${id}/parejas`, { equipoId, password: "futbolin" });

    expect(mal.status).toBe(403);
    expect(bien.status).toBe(200);
    const t = await ver(uno, id);
    expect(t.parejas).toHaveLength(1);
    expect(t.parejas[0]).toMatchObject({ nombre: "ana-pablo", color: "#E5484D" });
    expect(t.miParejaId).toBe(t.parejas[0].id);
  });

  it("un jugador no puede estar dos veces en el mismo torneo", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id;
    const { uno, equipoId } = await equipo("ana", "pablo");
    const luis = await createPlayer("luis");
    const otro = await post(uno, "/equipos", { nombre: "Segundo", color: "#3E63DD", companero: "luis" });
    await post(luis, `/equipos/${otro.body.data.id}/aceptar`);
    await post(uno, `/torneos/${id}/parejas`, { equipoId, password: "futbolin" });

    const res = await post(uno, `/torneos/${id}/parejas`, { equipoId: otro.body.data.id, password: "futbolin" });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("JUGADOR_YA_INSCRITO");
  });

  it("no se apunta un equipo ajeno ni uno pendiente", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id;
    const { equipoId } = await equipo("ana", "pablo");
    const luis = await createPlayer("luis");
    await createPlayer("marta");
    const pendiente = await post(luis, "/equipos", { nombre: "Pendiente", color: "#3E63DD", companero: "marta" });

    expect((await post(luis, `/torneos/${id}/parejas`, { equipoId, password: "futbolin" })).status).toBe(404);
    expect(
      (await post(luis, `/torneos/${id}/parejas`, { equipoId: pendiente.body.data.id, password: "futbolin" })).status
    ).toBe(404);
  });

  it("solo quien organiza añade parejas a mano y marca cabezas de serie", async () => {
    const { orga, id, parejas } = await torneoManual(1);
    const ana = await createPlayer("ana");

    const ajeno = await post(ana, `/torneos/${id}/parejas/manual`, { nombre: "Intrusa", jugadores: ["a", "b"] });

    expect(ajeno.status).toBe(403);
    const t = await ver(orga, id);
    expect(t.parejas[0]).toMatchObject({ id: parejas[0], nombre: "Pareja 1", cabezaDeSerie: 1 });
    expect(t.parejas[0].jugadores.map((j: any) => j.nombre)).toEqual(["J1a", "J1b"]);
  });

  it("antes del sorteo una pareja se puede quitar", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const res = await api().delete(`/torneos/${id}/parejas/${parejas[0]}`).set(bearer(orga.token));
    expect(res.status).toBe(200);
    expect((await ver(orga, id)).parejas).toHaveLength(1);
  });
});

describe("cabezas de serie", () => {
  const poner = (de: Jugador, id: string, parejaIds: string[]) =>
    api().put(`/torneos/${id}/cabezas-de-serie`).set(bearer(de.token)).send({ parejaIds });
  const cabezas = (t: any) =>
    Object.fromEntries(t.parejas.map((p: any) => [p.nombre, p.cabezaDeSerie]));

  it("se fijan todas de una vez, en el orden dado; las demás dejan de serlo", async () => {
    const { orga, id, parejas } = await torneoManual(4);
    const res = await poner(orga, id, [parejas[2], parejas[0]]);
    expect(res.status).toBe(200);
    expect(cabezas(res.body.data)).toEqual({ "Pareja 1": 2, "Pareja 2": null, "Pareja 3": 1, "Pareja 4": null });
  });

  it("el sorteo las respeta: la 1 y la 2 van a lados opuestos del cuadro", async () => {
    const { orga, id, parejas } = await torneoManual(4);
    await poner(orga, id, [parejas[3], parejas[1]]);
    const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;
    expect(partido(t, "c-r1-0").parejaA).toBe(parejas[3]);
    expect(partido(t, "c-r1-1").parejaA).toBe(parejas[1]);
  });

  it("con la lista vacía no queda ninguna", async () => {
    const { orga, id } = await torneoManual(3);
    const res = await poner(orga, id, []);
    expect(Object.values(cabezas(res.body.data))).toEqual([null, null, null]);
  });

  it("no admite parejas repetidas ni de otro torneo", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    expect((await poner(orga, id, [parejas[0], parejas[0]])).status).toBe(400);
    const ajena = (await post(orga, `/torneos/${(await crearTorneo(orga)).body.data.id}/parejas/manual`, { nombre: "Ajena", jugadores: ["a", "b"] })).body.data.id;
    const res = await poner(orga, id, [ajena]);
    expect(res.status).toBe(404);
    // No se toca nada si la lista no vale
    expect(cabezas(await ver(orga, id))).toEqual({ "Pareja 1": 1, "Pareja 2": 2 });
  });

  it("solo quien organiza, y solo antes del sorteo", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const ana = await createPlayer("ana");
    expect((await poner(ana, id, [parejas[0]])).status).toBe(403);
    await post(orga, `/torneos/${id}/sortear`);
    const tarde = await poner(orga, id, [parejas[1]]);
    expect(tarde.status).toBe(409);
    expect(tarde.body.error.code).toBe("SORTEO_HECHO");
  });
});

describe("sorteo", () => {
  it("genera el cuadro, cierra la inscripción y llama el primer partido a la mesa", async () => {
    const { orga, id, parejas } = await torneoManual(4);

    const res = await post(orga, `/torneos/${id}/sortear`);

    expect(res.status).toBe(200);
    const t = res.body.data;
    expect(t).toMatchObject({ estado: "en_curso", inscripcionAbierta: false });
    expect(t.categorias[0].fase).toBe("cuadro");
    expect(t.partidos).toHaveLength(3);
    expect(partido(t, "c-r1-0")).toMatchObject({
      parejaA: parejas[0], parejaB: parejas[3], estado: "llamado", mesa: 1,
    });
    expect(partido(t, "c-r1-1")).toMatchObject({ estado: "pendiente", mesa: null });
  });

  it("no se puede sortear con menos de 2 parejas ni sin ser organizador", async () => {
    const { orga, id } = await torneoManual(1);
    const ana = await createPlayer("ana");
    expect((await post(orga, `/torneos/${id}/sortear`)).status).toBe(409);
    expect((await post(ana, `/torneos/${id}/sortear`)).status).toBe(403);
  });

  it("tras el sorteo ya no se admiten inscripciones", async () => {
    const { orga, id } = await torneoManual(2);
    await post(orga, `/torneos/${id}/sortear`);
    const res = await post(orga, `/torneos/${id}/parejas/manual`, { nombre: "Tarde", jugadores: ["a", "b"] });
    expect(res.status).toBe(409);
  });

  it("se puede deshacer mientras no se haya jugado nada", async () => {
    const { orga, id } = await torneoManual(4);
    await post(orga, `/torneos/${id}/sortear`);

    const res = await post(orga, `/torneos/${id}/deshacer-sorteo`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ estado: "inscripcion", partidos: [] });
  });

  it("no se puede deshacer con algún partido jugado", async () => {
    const { orga, id } = await torneoManual(4);
    const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;
    await resultado(orga, id, t, "c-r1-0");
    expect((await post(orga, `/torneos/${id}/deshacer-sorteo`)).status).toBe(409);
  });
});

describe("resultados", () => {
  /** Final directa entre dos equipos con cuenta */
  const final = async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id as string;
    const local = await equipo("ana", "pablo");
    const visitante = await equipo("luis", "marta");
    for (const e of [local, visitante]) {
      const p = await post(e.uno, `/torneos/${id}/parejas`, { equipoId: e.equipoId, password: "futbolin" });
      await api().patch(`/torneos/${id}/parejas/${p.body.data.id}`).set(bearer(orga.token))
        .send({ cabezaDeSerie: e === local ? 1 : 2 });
    }
    const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;
    return { orga, id, local, visitante, t, ruta: `/torneos/${id}/partidos/${t.partidos[0].id}` };
  };

  it("lo envía una pareja y queda a la espera de que la rival confirme", async () => {
    const { local, ruta } = await final();

    const res = await post(local.uno, `${ruta}/resultado`, { juegos: GANA_A });

    expect(res.status).toBe(200);
    expect(res.body.data.partidos[0]).toMatchObject({ estado: "enviado", juegos: GANA_A, ganador: null });
    expect(res.body.data.partidos[0].confirmarAntesDe).toEqual(expect.any(String));
  });

  it("no lo puede confirmar la misma pareja que lo envió", async () => {
    const { local, ruta } = await final();
    await post(local.uno, `${ruta}/resultado`, { juegos: GANA_A });
    expect((await post(local.dos, `${ruta}/confirmar`)).status).toBe(403);
  });

  it("al confirmar la rival, el partido termina y el torneo finaliza con sus puestos", async () => {
    const { local, visitante, ruta, id } = await final();
    await post(local.uno, `${ruta}/resultado`, { juegos: GANA_A });

    const res = await post(visitante.dos, `${ruta}/confirmar`);

    expect(res.status).toBe(200);
    const t = res.body.data;
    expect(t.partidos[0]).toMatchObject({ estado: "finalizado", ganador: t.partidos[0].parejaA, mesa: 1 });
    expect(t.estado).toBe("finalizado");
    const puestos = Object.fromEntries(t.parejas.map((p: any) => [p.id, p.puestoFinal]));
    expect(puestos[t.partidos[0].parejaA]).toBe(1);
    expect(puestos[t.partidos[0].parejaB]).toBe(2);
    expect((await ver(local.uno, id)).version).toBeGreaterThan(1);
  });

  it("si la rival lo rechaza queda en disputa y lo resuelve quien organiza", async () => {
    const { orga, local, visitante, ruta } = await final();
    await post(local.uno, `${ruta}/resultado`, { juegos: GANA_A });

    const rechazo = await post(visitante.uno, `${ruta}/rechazar`);
    const arreglo = await post(orga, `${ruta}/resultado`, { juegos: GANA_B });

    expect(rechazo.body.data.partidos[0].estado).toBe("disputa");
    expect(arreglo.body.data.partidos[0]).toMatchObject({
      estado: "finalizado", juegos: GANA_B, ganador: arreglo.body.data.partidos[0].parejaB,
    });
  });

  it("rechaza un marcador imposible y a quien no juega el partido", async () => {
    const { local, ruta } = await final();
    const ajeno = await createPlayer("ajeno");
    expect((await post(local.uno, `${ruta}/resultado`, { juegos: [{ a: 6, b: 3 }] })).status).toBe(400);
    expect((await post(ajeno, `${ruta}/resultado`, { juegos: GANA_A })).status).toBe(403);
  });

  it("pasado el plazo sin respuesta, el resultado enviado se da por bueno", async () => {
    const { local, ruta, id } = await final();
    await post(local.uno, `${ruta}/resultado`, { juegos: GANA_A });
    await PartidoTorneoModel.updateMany({}, { $set: { confirmarAntesDe: new Date(Date.now() - 1000) } });
    vi.mocked(verifyGoogleIdToken).mockResolvedValue({
      email: "scheduler@test.iam.gserviceaccount.com",
      emailVerified: true,
    });

    const tick = await api().post("/internal/cron/tick").set("Authorization", "Bearer x");

    expect(tick.status).toBe(200);
    expect((await ver(local.uno, id)).partidos[0].estado).toBe("finalizado");
  });

  it("guarda en el historial quién cambió un resultado, con el valor anterior y el nuevo", async () => {
    const { orga, local, visitante, ruta, id } = await final();
    await post(local.uno, `${ruta}/resultado`, { juegos: GANA_A });
    await post(visitante.uno, `${ruta}/confirmar`);
    await post(orga, `${ruta}/resultado`, { juegos: GANA_B });

    const res = await api().get(`/torneos/${id}/historial`).set(bearer(orga.token));

    expect(res.status).toBe(200);
    const correccion = res.body.data.find((e: any) => e.tipo === "resultado_corregido");
    expect(correccion).toMatchObject({
      actor: { id: orga.id, nombre: "orga" },
      antes: { juegos: GANA_A },
      despues: { juegos: GANA_B },
    });
    expect(res.body.data.map((e: any) => e.tipo)).toEqual(
      expect.arrayContaining(["sorteo", "resultado_enviado", "resultado_confirmado"])
    );
    expect((await api().get(`/torneos/${id}/historial`).set(bearer(local.uno.token))).status).toBe(403);
  });
});

describe("desarrollo del torneo", () => {
  it("el ganador pasa a la final y la mesa libre recibe el siguiente partido", async () => {
    const { orga, id, parejas } = await torneoManual(4);
    let t = (await post(orga, `/torneos/${id}/sortear`)).body.data;

    t = (await resultado(orga, id, t, "c-r1-0")).body.data;

    expect(partido(t, "c-r1-0")).toMatchObject({ estado: "finalizado", ganador: parejas[0] });
    expect(partido(t, "c-r2-0").parejaA).toBe(parejas[0]);
    expect(partido(t, "c-r1-1")).toMatchObject({ estado: "llamado", mesa: 1 });
  });

  it("dos resultados enviados a la vez no se pisan", async () => {
    const { orga, id, parejas } = await torneoManual(4, { numMesas: 2 });
    const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;

    const respuestas = await Promise.all([
      resultado(orga, id, t, "c-r1-0", GANA_A),
      resultado(orga, id, t, "c-r1-1", GANA_B),
    ]);

    expect(respuestas.map((r) => r.status)).toEqual([200, 200]);
    const final = partido(await ver(orga, id), "c-r2-0");
    expect([final.parejaA, final.parejaB]).toEqual([parejas[0], parejas[2]]);
  });

  it("juega grupos, pasa al cuadro cuando quien organiza lo abre y termina con campeona", async () => {
    const { orga, id } = await torneoManual(4, {
      categoria: {
        formato: "grupos_eliminatoria",
        pasan: 2,
        formatoGrupos: { golesPorJuego: 7, mejorDe: 1 },
        formatoCuadro: { golesPorJuego: 7, mejorDe: 3 },
      },
    });
    let t = (await post(orga, `/torneos/${id}/sortear`, { numGrupos: 1 })).body.data;
    expect(t.categorias[0].fase).toBe("grupos");
    expect(t.partidos).toHaveLength(6);

    const pronto = await post(orga, `/torneos/${id}/cuadro`);
    expect(pronto.status).toBe(409);

    for (const p of t.partidos) {
      t = (await post(orga, `/torneos/${id}/partidos/${p.id}/resultado`, { juegos: GANA_A })).body.data;
    }
    expect(t.categorias[0].grupos[0].tabla).toHaveLength(4);
    expect(t.categorias[0].grupos[0].tabla[0].ganados).toBeGreaterThanOrEqual(2);

    t = (await post(orga, `/torneos/${id}/cuadro`)).body.data;
    expect(t.categorias[0].fase).toBe("cuadro");
    const final = t.partidos.find((p: any) => p.fase === "cuadro");
    expect([final.parejaA, final.parejaB]).toEqual(
      t.categorias[0].grupos[0].tabla.slice(0, 2).map((f: any) => f.pareja)
    );

    // La final es al mejor de 3: un solo juego no vale
    const corto = await post(orga, `/torneos/${id}/partidos/${final.id}/resultado`, { juegos: GANA_A });
    expect(corto.status).toBe(400);
    t = (await post(orga, `/torneos/${id}/partidos/${final.id}/resultado`, {
      juegos: [...GANA_A, ...GANA_A],
    })).body.data;
    expect(t.estado).toBe("finalizado");
  });

  describe("los grupos se deciden al sortear, cuando ya se sabe cuántas parejas hay", () => {
    const conGrupos = (n: number, pasan = 2) =>
      torneoManual(n, {
        categoria: {
          formato: "grupos_eliminatoria",
          pasan,
          formatoGrupos: { golesPorJuego: 7, mejorDe: 1 },
          formatoCuadro: { golesPorJuego: 7, mejorDe: 1 },
        },
      });

    it("un torneo con grupos se crea sin decir cuántos habrá", async () => {
      const { orga, id } = await conGrupos(0);
      expect((await ver(orga, id)).categorias[0]).toMatchObject({ formato: "grupos_eliminatoria", numGrupos: null, pasan: 2 });
    });

    it("al sortear se reparten las parejas en los grupos pedidos", async () => {
      const { orga, id } = await conGrupos(7);
      const t = (await post(orga, `/torneos/${id}/sortear`, { numGrupos: 2 })).body.data;
      expect(t.categorias[0].numGrupos).toBe(2);
      expect(t.categorias[0].grupos.map((g: any) => g.tabla.length).sort()).toEqual([3, 4]);
    });

    it("sin decir cuántos grupos no se sortea", async () => {
      const { orga, id } = await conGrupos(8);
      const res = await post(orga, `/torneos/${id}/sortear`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("FALTAN_GRUPOS");
      expect((await ver(orga, id)).categorias[0].fase).toBe("inscripcion");
    });

    it("no admite más grupos de los que las parejas pueden llenar", async () => {
      const { orga, id } = await conGrupos(5);
      // 3 grupos con 5 parejas dejaría uno con una sola
      const res = await post(orga, `/torneos/${id}/sortear`, { numGrupos: 3 });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("GRUPOS_PEQUENOS");
    });

    it("no admite grupos de los que tendrían que pasar más parejas de las que tienen", async () => {
      const { orga, id } = await conGrupos(6, 3);
      // 3 grupos de 2 y pasan 3 de cada uno: imposible
      const res = await post(orga, `/torneos/${id}/sortear`, { numGrupos: 3 });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("GRUPOS_PEQUENOS");
    });

    it("tras deshacer el sorteo se puede repetir con otro número de grupos", async () => {
      const { orga, id } = await conGrupos(8);
      await post(orga, `/torneos/${id}/sortear`, { numGrupos: 2 });
      await post(orga, `/torneos/${id}/deshacer-sorteo`);
      const t = (await post(orga, `/torneos/${id}/sortear`, { numGrupos: 4 })).body.data;
      expect(t.categorias[0].grupos).toHaveLength(4);
    });
  });

  describe("parejas sabidas o no al crear", () => {
    const GRUPOS = {
      formato: "grupos_eliminatoria",
      formatoGrupos: { golesPorJuego: 7, mejorDe: 1 },
      formatoCuadro: { golesPorJuego: 7, mejorDe: 1 },
    };
    const jugarGrupos = async (orga: Jugador, id: string, t: any) => {
      for (const p of t.partidos) {
        t = (await post(orga, `/torneos/${id}/partidos/${p.id}/resultado`, { juegos: GANA_A })).body.data;
      }
      return t;
    };

    it("sin saber cuántas parejas habrá, se crea sin grupos ni cuántas pasan", async () => {
      const { orga, id } = await torneoManual(0, { categoria: GRUPOS });
      expect((await ver(orga, id)).categorias[0]).toMatchObject({ numGrupos: null, pasan: null, plazas: null });
    });

    it("entonces al sortear hay que decir cuántas pasan además de los grupos", async () => {
      const { orga, id } = await torneoManual(8, { categoria: GRUPOS });
      const sin = await post(orga, `/torneos/${id}/sortear`, { numGrupos: 2 });
      expect(sin.status).toBe(400);
      expect(sin.body.error.code).toBe("FALTA_PASAN");

      const t = (await post(orga, `/torneos/${id}/sortear`, { numGrupos: 2, pasan: 2 })).body.data;
      expect(t.categorias[0]).toMatchObject({ numGrupos: 2, pasan: 2, fase: "grupos" });
    });

    it("sabiendo cuántas son, grupos y pasan quedan decididos y el sorteo no pregunta nada", async () => {
      const { orga, id } = await torneoManual(8, { categoria: { ...GRUPOS, plazas: 8, numGrupos: 2, pasan: 2 } });
      expect((await ver(orga, id)).categorias[0]).toMatchObject({ plazas: 8, numGrupos: 2, pasan: 2 });
      const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;
      expect(t.categorias[0].grupos).toHaveLength(2);
    });

    it("si al final vienen menos, al sortear se pueden cambiar los grupos previstos", async () => {
      const { orga, id } = await torneoManual(4, { categoria: { ...GRUPOS, plazas: 8, numGrupos: 4, pasan: 1 } });
      const t = (await post(orga, `/torneos/${id}/sortear`, { numGrupos: 2 })).body.data;
      expect(t.categorias[0]).toMatchObject({ numGrupos: 2, pasan: 1 });
    });

    it("con las plazas cerradas no entra una pareja más", async () => {
      const { orga, id } = await torneoManual(2, { categoria: { formato: "eliminatoria", formatoCuadro: { golesPorJuego: 7, mejorDe: 1 }, plazas: 2 } });
      const res = await post(orga, `/torneos/${id}/parejas/manual`, { nombre: "Sobra", jugadores: ["a", "b"] });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("TORNEO_LLENO");
    });

    it("no admite prever más grupos de los que llenan las plazas", async () => {
      const orga = await organizador();
      const res = await crearTorneo(orga, { categoria: { ...GRUPOS, plazas: 5, numGrupos: 3, pasan: 1 } });
      expect(res.status).toBe(400);
    });

    it("pueden pasar todas: los grupos solo deciden el sitio de cada una en el cuadro", async () => {
      const { orga, id } = await torneoManual(7, { categoria: { ...GRUPOS, pasan: "todas" } });
      let t = (await post(orga, `/torneos/${id}/sortear`, { numGrupos: 2 })).body.data;
      expect(t.categorias[0].pasan).toBe("todas");
      t = await jugarGrupos(orga, id, t);
      t = (await post(orga, `/torneos/${id}/cuadro`)).body.data;

      const primera = t.partidos.filter((p: any) => p.fase === "cuadro" && p.ronda === 1);
      const enCuadro = primera.flatMap((p: any) => [p.parejaA, p.parejaB]).filter(Boolean);
      expect(new Set(enCuadro).size).toBe(7);
      // 7 parejas en un cuadro de 8: la exención es para una primera de grupo
      const exenta = primera.find((p: any) => !p.parejaB).parejaA;
      expect(t.categorias[0].grupos.map((g: any) => g.tabla[0].pareja)).toContain(exenta);
    });

    it("con todas pasando no se cruzan en primera ronda dos parejas del mismo grupo", async () => {
      const { orga, id } = await torneoManual(8, { categoria: { ...GRUPOS, pasan: "todas" } });
      let t = (await post(orga, `/torneos/${id}/sortear`, { numGrupos: 2 })).body.data;
      t = await jugarGrupos(orga, id, t);
      t = (await post(orga, `/torneos/${id}/cuadro`)).body.data;
      const grupoDe = (pareja: string) => t.categorias[0].grupos.findIndex((g: any) => g.parejas.includes(pareja));
      for (const p of t.partidos.filter((x: any) => x.fase === "cuadro" && x.ronda === 1)) {
        expect(grupoDe(p.parejaA)).not.toBe(grupoDe(p.parejaB));
      }
    });
  });

  describe("semifinales y final con formato propio", () => {
    const SEMI = { golesPorJuego: 7, mejorDe: 3 };
    const FINAL = { golesPorJuego: 9, mejorDe: 1 };
    const conRondas = () =>
      torneoManual(4, {
        categoria: {
          formato: "eliminatoria",
          formatoCuadro: { golesPorJuego: 7, mejorDe: 1 },
          formatoSemifinal: SEMI,
          formatoFinal: FINAL,
          tercerPuesto: true,
        },
      });

    it("el torneo guarda los formatos y cada partido dice con cuál se juega", async () => {
      const { orga, id } = await conRondas();
      const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;
      expect(t.categorias[0]).toMatchObject({ formatoSemifinal: SEMI, formatoFinal: FINAL });
      expect(partido(t, "c-r1-0").formato).toEqual(SEMI);
      expect(partido(t, "c-r2-0").formato).toEqual(FINAL);
      expect(partido(t, "c-3").formato).toEqual(SEMI);
    });

    it("una semifinal al mejor de 3 no se acaba con un solo partido, y la final va a 9 goles", async () => {
      const { orga, id } = await conRondas();
      let t = (await post(orga, `/torneos/${id}/sortear`)).body.data;

      expect((await resultado(orga, id, t, "c-r1-0", GANA_A)).status).toBe(400);
      await resultado(orga, id, t, "c-r1-0", [...GANA_A, ...GANA_A]);
      t = (await resultado(orga, id, t, "c-r1-1", [...GANA_A, ...GANA_A])).body.data;

      // La final es a 9: un 7-3 no vale
      expect((await resultado(orga, id, t, "c-r2-0", GANA_A)).status).toBe(400);
      const fin = await resultado(orga, id, t, "c-r2-0", [{ a: 9, b: 4 }]);
      expect(fin.status).toBe(200);
    });

    it("sin formatos propios todo el cuadro va igual", async () => {
      const { orga, id } = await torneoManual(4);
      const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;
      expect(t.categorias[0]).toMatchObject({ formatoSemifinal: null, formatoFinal: null });
      expect(partido(t, "c-r2-0").formato).toEqual({ golesPorJuego: 7, mejorDe: 1 });
    });
  });

  it("al retirar una pareja con el torneo empezado, su rival pasa de ronda", async () => {
    const { orga, id, parejas } = await torneoManual(4);
    await post(orga, `/torneos/${id}/sortear`);

    const res = await api().delete(`/torneos/${id}/parejas/${parejas[0]}`).set(bearer(orga.token));

    const t = res.body.data;
    expect(t.parejas.find((p: any) => p.id === parejas[0]).estado).toBe("retirada");
    expect(partido(t, "c-r2-0").parejaA).toBe(parejas[3]);
  });

  it("quien organiza marca un no presentado y gana la rival", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;

    const res = await post(orga, `/torneos/${id}/partidos/${t.partidos[0].id}/no-presentado`, {
      parejaId: parejas[0],
    });

    expect(res.body.data.partidos[0]).toMatchObject({ estado: "finalizado", ganador: parejas[1], juegos: [] });
  });

  it("quien organiza mueve un partido de mesa o lo devuelve a la cola", async () => {
    const { orga, id } = await torneoManual(4, { numMesas: 2 });
    const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;
    const ruta = `/torneos/${id}/partidos/${partido(t, "c-r1-0").id}/mesa`;

    const ocupada = await post(orga, ruta, { mesa: 2 });
    expect(ocupada.status).toBe(409);

    await api().patch(`/torneos/${id}`).set(bearer(orga.token)).send({ pausado: true });
    const cola = (await post(orga, ruta, { mesa: null })).body.data;
    expect(partido(cola, "c-r1-0")).toMatchObject({ estado: "pendiente", mesa: null });
  });

  it("en pausa no se llama a nadie; al reanudar se ocupan las mesas", async () => {
    const { orga, id } = await torneoManual(4);
    await api().patch(`/torneos/${id}`).set(bearer(orga.token)).send({ pausado: true });
    const parado = (await post(orga, `/torneos/${id}/sortear`)).body.data;
    expect(parado.partidos.every((p: any) => p.estado === "pendiente")).toBe(true);

    const res = await api().patch(`/torneos/${id}`).set(bearer(orga.token)).send({ pausado: false });
    expect(partido(res.body.data, "c-r1-0").estado).toBe("llamado");
  });
});

describe("quién ve y gestiona un torneo", () => {
  it("uno público se ve sin cuenta; uno privado, solo con su enlace o participando", async () => {
    const orga = await organizador();
    const publico = (await crearTorneo(orga)).body.data;
    const privado = (await crearTorneo(orga, { visibilidad: "privado", nombre: "Privado" })).body.data;
    const ana = await createPlayer("ana");

    expect((await api().get(`/torneos/${publico.id}`)).status).toBe(200);
    expect((await api().get(`/torneos/${publico.id}/version`)).body.data).toEqual({ version: 1 });
    expect((await api().get(`/torneos/${privado.id}`)).status).toBe(404);
    expect((await api().get(`/torneos/${privado.id}`).set(bearer(ana.token))).status).toBe(404);
    expect((await api().get(`/torneos/${privado.id}?t=${privado.tokenSeguimiento}`)).status).toBe(200);
    expect(publico.tokenSeguimiento).toEqual(expect.any(String));
    expect((await api().get(`/torneos/${publico.id}`)).body.data.tokenSeguimiento).toBeUndefined();
  });

  it("un colaborador árbitro mete resultados pero no sortea; uno organizador sí", async () => {
    const { orga, id } = await torneoManual(2);
    const arbitro = await createPlayer("arbi");

    const alta = await post(orga, `/torneos/${id}/colaboradores`, { username: "arbi", rol: "arbitro" });
    // Con su nombre, para poder enseñar la lista
    expect(alta.body.data.colaboradores).toEqual([{ userId: expect.any(String), nombre: "arbi", rol: "arbitro" }]);
    expect(alta.status).toBe(200);
    expect((await post(arbitro, `/torneos/${id}/sortear`)).status).toBe(403);

    const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;
    expect((await resultado(arbitro, id, t, "c-r1-0")).status).toBe(200);
  });

  it("un torneo de bar admite un solo colaborador y solo los gestiona quien lo creó", async () => {
    const { orga, id } = await torneoManual(1);
    const uno = await createPlayer("uno");
    await createPlayer("dos");
    await post(orga, `/torneos/${id}/colaboradores`, { username: "uno", rol: "organizador" });

    expect((await post(orga, `/torneos/${id}/colaboradores`, { username: "dos", rol: "arbitro" })).status).toBe(409);
    expect((await post(uno, `/torneos/${id}/colaboradores`, { username: "dos", rol: "arbitro" })).status).toBe(403);
  });

  it("un torneo puede jugarse en un sitio que no es un bar de la app", async () => {
    const orga = await organizador();
    const lugar = { nombre: "Pabellón Municipal", direccion: "Rúa do Deporte 1, Lugo", lat: 43.01, lng: -7.55, googlePlaceId: "abc" };

    const creado = await crearTorneo(orga, { lugar });

    expect(creado.status).toBe(200);
    expect(creado.body.data.lugar).toEqual(lugar);
    expect(creado.body.data.spot).toBeNull();
    const [enLista] = (await api().get("/torneos")).body.data;
    expect(enLista.lugar.nombre).toBe("Pabellón Municipal");
  });

  it("un torneo puede vincularse a un bar de la app y guarda su nombre y ciudad", async () => {
    const orga = await organizador();
    const spot = await createSpot();

    const { data } = (await crearTorneo(orga, { spotId: String(spot._id) })).body;

    expect(data.spot).toEqual({ id: String(spot._id), nombre: spot.nombre, ciudad: spot.ciudad });
    expect(data.lugar).toBeNull();
    expect((await api().get(`/torneos?spotId=${spot._id}`)).body.data.map((t: any) => t.id)).toEqual([data.id]);
  });

  it("no admite a la vez un bar de la app y otro sitio", async () => {
    const orga = await organizador();
    const res = await crearTorneo(orga, { spotId: "6b1d7d48216975323a602edb", lugar: { nombre: "Pabellón" } });
    expect(res.status).toBe(400);
  });

  it("dice a cada cuenta si puede crear torneos, para enseñarle o no la entrada", async () => {
    const permisos = async (de: Jugador) =>
      (await api().get("/torneos/permisos").set(bearer(de.token))).body.data;

    expect(await permisos(await organizador())).toEqual({ crear: true, grandes: false });
    expect(await permisos(await createPlayer("luis"))).toEqual({ crear: false, grandes: false });
  });

  it("lista mis torneos: los que organizo y los que juego", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id;
    const { uno, equipoId } = await equipo("ana", "pablo");
    await post(uno, `/torneos/${id}/parejas`, { equipoId, password: "futbolin" });
    const lista = async (de: Jugador) =>
      (await api().get("/torneos/mios").set(bearer(de.token))).body.data.map((t: any) => t.id);

    expect(await lista(orga)).toEqual([id]);
    expect(await lista(uno)).toEqual([id]);
    expect(await lista(await createPlayer("luis"))).toEqual([]);
  });

  it("quien lo creó puede borrarlo antes del sorteo, no después", async () => {
    const { orga, id } = await torneoManual(2);
    const otro = (await crearTorneo(orga, { nombre: "Otro" })).body.data.id;
    await post(orga, `/torneos/${id}/sortear`);

    expect((await api().delete(`/torneos/${otro}`).set(bearer(orga.token))).status).toBe(200);
    expect((await api().delete(`/torneos/${id}`).set(bearer(orga.token))).status).toBe(409);
  });
});

describe("quien organiza añade parejas con cuenta", () => {
  const MANUAL = { inscripcion: { modo: "manual" } };
  const nuevo = async (cambios: Record<string, unknown> = MANUAL) => {
    const orga = await organizador();
    return { orga, id: (await crearTorneo(orga, cambios)).body.data.id as string };
  };

  describe("POST /torneos/:id/parejas/equipo", () => {
    it("añade un equipo que ya existe, con su nombre, color y jugadores, aunque el torneo sea de alta manual", async () => {
      const { orga, id } = await nuevo();
      const { uno, dos, equipoId } = await equipo("ana", "pablo");

      const res = await post(orga, `/torneos/${id}/parejas/equipo`, { equipoId });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        equipoId, nombre: "ana-pablo", color: "#E5484D",
        jugadores: [{ userId: uno.id, nombre: "ana" }, { userId: dos.id, nombre: "pablo" }],
      });
      // Cada jugador lo ve como su torneo y su pareja
      expect((await ver(dos, id)).miParejaId).toBe(res.body.data.id);
    });

    it("solo lo hace quien organiza", async () => {
      const { id } = await nuevo();
      const { uno, equipoId } = await equipo("ana", "pablo");
      expect((await post(uno, `/torneos/${id}/parejas/equipo`, { equipoId })).status).toBe(403);
    });

    it("no admite un equipo pendiente o que no existe", async () => {
      const { orga, id } = await nuevo();
      const ana = await createPlayer("ana");
      await createPlayer("pablo");
      const pendiente = (await post(ana, "/equipos", { nombre: "A medias", color: "#E5484D", companero: "pablo" })).body.data.id;
      for (const equipoId of [pendiente, "0123456789abcdef01234567"]) {
        const res = await post(orga, `/torneos/${id}/parejas/equipo`, { equipoId });
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("EQUIPO_NO_ENCONTRADO");
      }
    });

    it("no apunta dos veces a un mismo jugador", async () => {
      const { orga, id } = await nuevo();
      const { equipoId } = await equipo("ana", "pablo");
      await post(orga, `/torneos/${id}/parejas/equipo`, { equipoId });
      const res = await post(orga, `/torneos/${id}/parejas/equipo`, { equipoId });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("JUGADOR_YA_INSCRITO");
    });

    it("respeta las plazas del torneo", async () => {
      const { orga, id } = await nuevo({ ...MANUAL, categoria: { ...BASE.categoria, plazas: 2 } });
      await post(orga, `/torneos/${id}/parejas/manual`, { nombre: "Uno", jugadores: ["a", "b"] });
      await post(orga, `/torneos/${id}/parejas/manual`, { nombre: "Dos", jugadores: ["c", "d"] });
      const { equipoId } = await equipo("ana", "pablo");
      expect((await post(orga, `/torneos/${id}/parejas/equipo`, { equipoId })).body.error.code).toBe("TORNEO_LLENO");
    });
  });

  describe("alta a mano con jugadores que tienen cuenta", () => {
    it("un jugador puede ser una cuenta y el otro solo un nombre", async () => {
      const { orga, id } = await nuevo();
      const ana = await createPlayer("ana");

      const res = await post(orga, `/torneos/${id}/parejas/manual`, { nombre: "Ana y Luis", jugadores: [{ userId: ana.id }, "Luis"] });

      expect(res.status).toBe(200);
      expect(res.body.data.jugadores).toEqual([{ userId: ana.id, nombre: "ana" }, { userId: null, nombre: "Luis" }]);
      expect((await ver(ana, id)).miParejaId).toBe(res.body.data.id);
    });

    it("no admite una cuenta que no existe, la misma dos veces, ni a quien ya juega el torneo", async () => {
      const { orga, id } = await nuevo();
      const ana = await createPlayer("ana");
      const manual = (jugadores: unknown[]) => post(orga, `/torneos/${id}/parejas/manual`, { nombre: "Pareja", jugadores });

      expect((await manual([{ userId: "0123456789abcdef01234567" }, "Luis"])).body.error.code).toBe("JUGADOR_NO_ENCONTRADO");
      expect((await manual([{ userId: ana.id }, { userId: ana.id }])).body.error.code).toBe("JUGADOR_REPETIDO");
      expect((await manual([{ userId: ana.id }, "Luis"])).status).toBe(200);
      expect((await manual([{ userId: ana.id }, "Otro"])).body.error.code).toBe("JUGADOR_YA_INSCRITO");
    });
  });
});

describe("GET /equipos/buscar", () => {
  const buscar = (de: Jugador, q: string) => api().get("/equipos/buscar").query({ q }).set(bearer(de.token));

  it("encuentra equipos activos por su nombre o por el de un jugador, con lo justo para reconocerlos", async () => {
    const orga = await organizador();
    const { equipoId } = await equipo("ana", "pablo");
    await equipo("marta", "luis");

    const porNombre = await buscar(orga, "ANA-P");
    expect(porNombre.status).toBe(200);
    expect(porNombre.body.data).toEqual([
      { id: equipoId, nombre: "ana-pablo", color: "#E5484D", fotoUrl: null, jugadores: [{ nombre: "ana" }, { nombre: "pablo" }] },
    ]);
    expect((await buscar(orga, "pab")).body.data.map((e: any) => e.id)).toEqual([equipoId]);
  });

  it("no enseña equipos pendientes ni disueltos", async () => {
    const orga = await organizador();
    const ana = await createPlayer("ana");
    await createPlayer("pablo");
    await post(ana, "/equipos", { nombre: "A medias", color: "#E5484D", companero: "pablo" });
    const { uno, equipoId } = await equipo("marta", "luis");
    await api().delete(`/equipos/${equipoId}`).set(bearer(uno.token));

    expect((await buscar(orga, "a medias")).body.data).toEqual([]);
    expect((await buscar(orga, "marta")).body.data).toEqual([]);
  });

  it("pide al menos 2 letras y exige sesión", async () => {
    const orga = await organizador();
    expect((await buscar(orga, "a")).status).toBe(400);
    expect((await api().get("/equipos/buscar").query({ q: "ana" })).status).toBe(401);
  });
});

describe("GET /torneos/avisos", () => {
  const avisos = async (de: Jugador) => (await api().get("/torneos/avisos").set(bearer(de.token))).body.data as any[];

  /** Torneo empezado con dos equipos con cuenta: ana-pablo contra marta-luis, llamados a la mesa 1 */
  const empezado = async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id as string;
    const uno = await equipo("ana", "pablo");
    const dos = await equipo("marta", "luis");
    await post(uno.uno, `/torneos/${id}/parejas`, { equipoId: uno.equipoId, password: "futbolin" });
    await post(dos.uno, `/torneos/${id}/parejas`, { equipoId: dos.equipoId, password: "futbolin" });
    const tokens: Record<string, string> = {};
    for (const j of [uno.uno, uno.dos, dos.uno, dos.dos]) tokens[j.username] = await registerDevice(j);
    await clearPushes();
    await post(orga, `/torneos/${id}/sortear`);
    const t = await ver(orga, id);
    /** Avisos push de un tipo, por nombre de quien los recibe */
    const push = async (tipo: string) =>
      (await sentPushes()).filter((p) => p.data.tipo === tipo).map((p) => ({ ...p, para: Object.keys(tokens).find((n) => tokens[n] === p.to)! }));
    return { orga, id, ana: uno.uno, pablo: uno.dos, marta: dos.uno, partido: t.partidos[0], t, push };
  };

  it("a quien tiene un partido llamado le dice en qué mesa y contra quién", async () => {
    const { id, ana, partido } = await empezado();
    expect(await avisos(ana)).toEqual([
      { tipo: "te_toca", torneoId: id, torneo: "Torneo del Bar Pepe", partidoId: partido.id, rival: "marta-luis", mesa: 1, formato: partido.formato },
    ]);
  });

  it("cuando el rival envía el resultado, los dos de la otra pareja tienen que confirmarlo", async () => {
    const { id, ana, pablo, marta, partido, t } = await empezado();
    await post(marta, `/torneos/${id}/partidos/${partido.id}/resultado`, { juegos: GANA_A });

    // Los goles propios van siempre primero, se juegue en el lado que se juegue
    const anaEsA = t.parejas.find((p: any) => p.id === partido.parejaA).nombre === "ana-pablo";
    const juegos = anaEsA ? GANA_A : [{ a: 3, b: 7 }];
    for (const jugador of [ana, pablo]) {
      const [aviso] = await avisos(jugador);
      expect(aviso).toMatchObject({ tipo: "confirmar", torneoId: id, partidoId: partido.id, rival: "marta-luis", juegos, confirmarAntesDe: expect.any(String) });
    }
    // Quien lo envió espera la respuesta
    expect(await avisos(marta)).toEqual([
      { tipo: "espera", motivo: "confirmacion", torneoId: id, torneo: "Torneo del Bar Pepe", partidoId: partido.id, rival: "ana-pablo" },
    ]);
  });

  it("confirmado el resultado, el aviso desaparece", async () => {
    const { id, ana, marta, partido } = await empezado();
    await post(marta, `/torneos/${id}/partidos/${partido.id}/resultado`, { juegos: GANA_A });
    await post(ana, `/torneos/${id}/partidos/${partido.id}/confirmar`);
    expect(await avisos(ana)).toEqual([]);
  });

  it("el torneo lleva los mismos avisos de quien lo mira, para su tarjeta", async () => {
    const { orga, id, ana, partido } = await empezado();
    expect((await ver(ana, id)).misAvisos).toEqual(await avisos(ana));
    expect((await ver(ana, id)).misAvisos).toMatchObject([{ tipo: "te_toca", partidoId: partido.id }]);
    expect((await ver(orga, id)).misAvisos).toEqual([]);
  });

  it("con una sola mesa, a quien no le ha tocado todavía le dice a qué espera", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id as string;
    const jugadores: Jugador[] = [];
    for (const [a, b] of [["ana", "pablo"], ["marta", "luis"], ["sara", "ivan"], ["eva", "leo"]]) {
      const e = await equipo(a, b);
      jugadores.push(e.uno);
      await post(e.uno, `/torneos/${id}/parejas`, { equipoId: e.equipoId, password: "futbolin" });
    }
    await post(orga, `/torneos/${id}/sortear`);
    const todos = (await Promise.all(jugadores.map(avisos))).flat();
    // Una mesa: un partido llamado y el otro a la espera
    expect(todos.filter((a) => a.tipo === "te_toca")).toHaveLength(2);
    const esperando = todos.filter((a) => a.tipo === "espera");
    expect(esperando).toHaveLength(2);
    for (const a of esperando) expect(a).toMatchObject({ motivo: "mesa", rival: expect.any(String), partidoId: expect.any(String) });
  });

  describe("notificaciones al móvil", () => {
    it("al llamar un partido a una mesa, avisa a los cuatro jugadores de dónde y contra quién", async () => {
      const { id, partido, push } = await empezado();
      const enviados = await push("torneo_te_toca");
      expect(enviados.map((p) => p.para).sort()).toEqual(["ana", "luis", "marta", "pablo"]);
      expect(enviados.find((p) => p.para === "ana")).toMatchObject({
        title: "Te toca jugar · Mesa 1",
        body: "Contra marta-luis · Torneo del Bar Pepe",
        channelId: "torneos",
        priority: "high",
        data: { v: 1, tipo: "torneo_te_toca", torneoId: id, partidoId: partido.id, url: `/torneo/${id}?partido=${partido.id}` },
      });
      expect(enviados.find((p) => p.para === "marta")!.body).toBe("Contra ana-pablo · Torneo del Bar Pepe");
      // Sin campos de partida: FCM los mandaría como el texto "undefined"
      expect(enviados[0].data).not.toHaveProperty("partidaId");
    });

    it("al enviar un resultado, pide confirmarlo a la pareja rival con sus goles primero", async () => {
      const { id, marta, partido, t, push } = await empezado();
      await post(marta, `/torneos/${id}/partidos/${partido.id}/resultado`, { juegos: GANA_A });
      const enviados = await push("torneo_confirmar");
      expect(enviados.map((p) => p.para).sort()).toEqual(["ana", "pablo"]);
      const anaEsA = t.parejas.find((p: any) => p.id === partido.parejaA).nombre === "ana-pablo";
      expect(enviados[0]).toMatchObject({
        title: "Confirma el resultado",
        body: `marta-luis dice que habéis quedado ${anaEsA ? "7-3" : "3-7"}`,
        data: { torneoId: id, partidoId: partido.id },
      });
    });

    it("al rechazarlo, avisa a quien lo envió de que lo resuelve la organización", async () => {
      const { id, ana, marta, partido, push } = await empezado();
      await post(marta, `/torneos/${id}/partidos/${partido.id}/resultado`, { juegos: GANA_A });
      await post(ana, `/torneos/${id}/partidos/${partido.id}/rechazar`);
      const enviados = await push("torneo_resultado_rechazado");
      expect(enviados.map((p) => p.para).sort()).toEqual(["luis", "marta"]);
      expect(enviados[0]).toMatchObject({ title: "Resultado rechazado", body: "ana-pablo no está de acuerdo. Lo resuelve quien organiza." });
    });

    it("si el resultado lo mete la organización, no pide confirmar nada", async () => {
      const { orga, id, partido, push } = await empezado();
      await post(orga, `/torneos/${id}/partidos/${partido.id}/resultado`, { juegos: GANA_A });
      expect(await push("torneo_confirmar")).toEqual([]);
    });
  });

  it("quien no juega ningún torneo no tiene avisos, y hace falta sesión", async () => {
    const { orga } = await empezado();
    expect(await avisos(orga)).toEqual([]);
    expect((await api().get("/torneos/avisos")).status).toBe(401);
  });
});

describe("PUT /torneos/:id/cartel", () => {
  const subir = (de: Jugador, id: string, fichero = { filename: "cartel.png", contentType: "image/png" }) =>
    api().put(`/torneos/${id}/cartel`).set(bearer(de.token)).attach("file", Buffer.from("imagen"), fichero);

  it("si el almacenamiento falla, lo dice como fallo del servidor y no como petición mal hecha", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id as string;
    almacenamiento.falla = true;
    const res = await subir(orga, id);
    almacenamiento.falla = false;
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("ALMACENAMIENTO_NO_DISPONIBLE");
    expect(res.body.message).toBe("No se ha podido guardar la imagen. Inténtalo más tarde.");
    expect((await ver(orga, id)).cartelUrl).toBeNull();
  });

  it("quien organiza sube el cartel y el torneo lo enseña, también en las listas", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id as string;
    expect((await ver(orga, id)).cartelUrl).toBeNull();

    const res = await subir(orga, id);
    expect(res.status).toBe(200);
    const url = new RegExp(`^https://cdn.test/torneos/${id}/.+\\.png$`);
    expect(res.body.data.cartelUrl).toMatch(url);
    expect((await ver(orga, id)).cartelUrl).toMatch(url);
    const mios = (await api().get("/torneos/mios").set(bearer(orga.token))).body.data;
    expect(mios[0].cartelUrl).toMatch(url);
  });

  it("se puede cambiar con el torneo ya empezado", async () => {
    const { orga, id } = await torneoManual(4);
    await post(orga, `/torneos/${id}/sortear`);
    expect((await subir(orga, id)).status).toBe(200);
  });

  it("no lo sube quien no organiza, ni vale un fichero que no sea imagen", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id as string;
    expect((await subir(await createPlayer("luis"), id)).status).toBe(403);
    expect((await subir(orga, id, { filename: "a.txt", contentType: "text/plain" })).status).toBe(400);
    expect((await api().put(`/torneos/${id}/cartel`).set(bearer(orga.token))).status).toBe(400);
  });
});

describe("PATCH /torneos/:id: contraseña", () => {
  const editar = (de: Jugador, id: string, cuerpo: Record<string, unknown>) =>
    api().patch(`/torneos/${id}`).set(bearer(de.token)).send(cuerpo);

  it("quien organiza cambia la contraseña: la vieja deja de valer y la nueva sirve", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id as string;
    const res = await editar(orga, id, { password: "nueva-clave" });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("nueva-clave");

    const { uno, equipoId } = await equipo("ana", "pablo");
    expect((await post(uno, `/torneos/${id}/parejas`, { equipoId, password: "futbolin" })).status).toBe(403);
    expect((await post(uno, `/torneos/${id}/parejas`, { equipoId, password: "nueva-clave" })).status).toBe(200);
  });

  it("no acepta una contraseña demasiado corta, ni ponerla en un torneo de alta manual", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id as string;
    expect((await editar(orga, id, { password: "abc" })).status).toBe(400);
    const manual = (await crearTorneo(orga, { inscripcion: { modo: "manual" } })).body.data.id as string;
    const res = await editar(orga, manual, { password: "nueva-clave" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("SIN_CONTRASENA");
  });
});

describe("GET /torneos/trayectoria", () => {
  const trayectoria = async (de: Jugador, query: Record<string, string> = {}) =>
    (await api().get("/torneos/trayectoria").query(query).set(bearer(de.token))).body.data as any[];

  /** Torneo de dos equipos con cuenta ya terminado: gana la pareja A del único partido */
  const terminado = async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id as string;
    const uno = await equipo("ana", "pablo");
    const dos = await equipo("marta", "luis");
    await post(uno.uno, `/torneos/${id}/parejas`, { equipoId: uno.equipoId, password: "futbolin" });
    await post(dos.uno, `/torneos/${id}/parejas`, { equipoId: dos.equipoId, password: "futbolin" });
    await post(orga, `/torneos/${id}/sortear`);
    const antes = await ver(orga, id);
    await post(orga, `/torneos/${id}/partidos/${antes.partidos[0].id}/resultado`, { juegos: GANA_A });
    const t = await ver(orga, id);
    const ganaAna = t.parejas.find((p: any) => p.puestoFinal === 1).nombre === "ana-pablo";
    return { orga, id, uno, dos, ganaAna };
  };

  it("lista los torneos terminados que ha jugado, con su pareja, su puesto y sus partidos", async () => {
    const { id, uno, ganaAna } = await terminado();
    expect(await trayectoria(uno.uno)).toEqual([
      {
        torneoId: id, torneo: "Torneo del Bar Pepe", fecha: expect.any(String), cartelUrl: null,
        equipoId: uno.equipoId, pareja: "ana-pablo", companero: "pablo",
        puestoFinal: ganaAna ? 1 : 2, parejas: 2, jugados: 1, ganados: ganaAna ? 1 : 0,
      },
    ]);
    // Su compañero ve lo mismo, con ella de compañera
    expect((await trayectoria(uno.dos))[0]).toMatchObject({ companero: "ana", puestoFinal: ganaAna ? 1 : 2 });
  });

  it("se puede pedir la de uno de sus equipos, pero no la de un equipo ajeno", async () => {
    const { uno, dos } = await terminado();
    expect(await trayectoria(uno.uno, { equipoId: uno.equipoId })).toHaveLength(1);
    expect(await trayectoria(uno.uno, { equipoId: dos.equipoId })).toEqual([]);
  });

  it("un torneo a medias no cuenta, ni para quien solo lo organiza; y hace falta sesión", async () => {
    const { orga } = await terminado();
    expect(await trayectoria(orga)).toEqual([]);

    const id = (await crearTorneo(orga, { nombre: "Otro torneo" })).body.data.id as string;
    const e = await equipo("sara", "ivan");
    await post(e.uno, `/torneos/${id}/parejas`, { equipoId: e.equipoId, password: "futbolin" });
    expect(await trayectoria(e.uno)).toEqual([]);
    expect((await api().get("/torneos/trayectoria")).status).toBe(401);
  });
});

describe("PATCH /torneos/:id: formato", () => {
  const editar = (de: Jugador, id: string, categoria: Record<string, unknown>) =>
    api().patch(`/torneos/${id}`).set(bearer(de.token)).send({ categoria });
  const SIETE = { golesPorJuego: 7, mejorDe: 1 };

  it("el formato nuevo sustituye al anterior entero: lo que ya no se indica desaparece", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga, {
      categoria: { formato: "grupos_eliminatoria", plazas: 8, numGrupos: 2, pasan: 2, formatoGrupos: SIETE, formatoCuadro: SIETE, formatoSemifinal: { golesPorJuego: 9, mejorDe: 3 }, formatoFinal: { golesPorJuego: 9, mejorDe: 5 }, tercerPuesto: true },
    })).body.data.id as string;

    const res = await editar(orga, id, { formato: "eliminatoria", formatoCuadro: { golesPorJuego: 5, mejorDe: 3 } });
    expect(res.status).toBe(200);
    expect(res.body.data.categorias[0]).toMatchObject({
      formato: "eliminatoria", plazas: null, numGrupos: null, pasan: null, formatoGrupos: null,
      formatoCuadro: { golesPorJuego: 5, mejorDe: 3 }, formatoSemifinal: null, formatoFinal: null, tercerPuesto: false,
    });
  });

  it("no deja cerrar las plazas por debajo de las parejas ya apuntadas", async () => {
    const { orga, id } = await torneoManual(4);
    const res = await editar(orga, id, { formato: "eliminatoria", formatoCuadro: SIETE, plazas: 3 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("PLAZAS_INSUFICIENTES");
    expect((await editar(orga, id, { formato: "eliminatoria", formatoCuadro: SIETE, plazas: 4 })).status).toBe(200);
  });
});

describe("plazas sin cuenta: reclamarlas y vincularlas", () => {
  const plaza = (id: string, parejaId: string, n: number) => `/torneos/${id}/parejas/${parejaId}/plazas/${n}`;
  const pedirCodigo = async (orga: Jugador, id: string, parejaId: string, n = 0) =>
    (await post(orga, `${plaza(id, parejaId, n)}/codigo`)).body.data.codigo as string;
  const mirar = (de: Jugador, id: string, codigo: string) =>
    api().get(`/torneos/${id}/plazas/${codigo}`).set(bearer(de.token));
  const reclamar = (de: Jugador, id: string, codigo: string) => post(de, `/torneos/${id}/plazas/${codigo}/reclamar`);
  const jugadoresDe = async (de: Jugador, id: string, parejaId: string) =>
    (await ver(de, id)).parejas.find((p: any) => p.id === parejaId).jugadores;

  it("quien organiza saca un código de la plaza: corto, sin letras dudosas y siempre el mismo", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const codigo = await pedirCodigo(orga, id, parejas[0]);
    expect(codigo).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(await pedirCodigo(orga, id, parejas[0])).toBe(codigo);
    expect(await pedirCodigo(orga, id, parejas[0], 1)).not.toBe(codigo);
  });

  it("solo quien organiza saca códigos, y solo los ve él", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const ana = await createPlayer("ana");
    expect((await post(ana, `${plaza(id, parejas[0], 0)}/codigo`)).status).toBe(403);
    await pedirCodigo(orga, id, parejas[0]);
    expect(JSON.stringify(await ver(ana, id))).not.toMatch(/codigo/i);
  });

  it("con el código se ve de quién es la plaza antes de quedársela", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const ana = await createPlayer("ana");
    const codigo = await pedirCodigo(orga, id, parejas[0]);
    const res = await mirar(ana, id, codigo);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ parejaId: parejas[0], pareja: "Pareja 1", jugador: "J1a", companero: "J1b" });
  });

  it("reclamar la plaza la enlaza a la cuenta, con su nombre, y el torneo pasa a ser suyo", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const ana = await createPlayer("ana");
    const codigo = await pedirCodigo(orga, id, parejas[0]);

    const res = await reclamar(ana, id, codigo.toLowerCase().replace(/(.{4})/, "$1-"));
    expect(res.status).toBe(200);
    expect(res.body.data.miParejaId).toBe(parejas[0]);
    expect(await jugadoresDe(orga, id, parejas[0])).toEqual([
      { userId: ana.id, nombre: "ana" },
      { userId: null, nombre: "J1b" },
    ]);
    const mios = await api().get("/torneos/mios").set(bearer(ana.token));
    expect(mios.body.data.map((t: any) => t.id)).toContain(id);
  });

  it("el código vale una sola vez", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const [ana, luis] = [await createPlayer("ana"), await createPlayer("luis")];
    const codigo = await pedirCodigo(orga, id, parejas[0]);
    await reclamar(ana, id, codigo);
    const res = await reclamar(luis, id, codigo);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("CODIGO_NO_VALIDO");
    expect((await mirar(luis, id, codigo)).status).toBe(404);
  });

  it("un código inventado, o de otro torneo, no vale", async () => {
    const uno = await torneoManual(2);
    const ana = await createPlayer("ana");
    const codigo = await pedirCodigo(uno.orga, uno.id, uno.parejas[0]);
    const otro = (await crearTorneo(uno.orga)).body.data.id as string;
    expect((await reclamar(ana, otro, codigo)).status).toBe(404);
    expect((await reclamar(ana, uno.id, "ZZZZZZZZ")).status).toBe(404);
  });

  it("quien ya juega el torneo no puede quedarse otra plaza", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const ana = await createPlayer("ana");
    await reclamar(ana, id, await pedirCodigo(orga, id, parejas[0]));
    const res = await reclamar(ana, id, await pedirCodigo(orga, id, parejas[1]));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("JUGADOR_YA_INSCRITO");
  });

  it("se puede reclamar con el torneo terminado: el torneo entra en su historial", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const t = (await post(orga, `/torneos/${id}/sortear`)).body.data;
    await resultado(orga, id, t, "c-r1-0");
    const ana = await createPlayer("ana");
    expect((await reclamar(ana, id, await pedirCodigo(orga, id, parejas[0]))).status).toBe(200);
    const historial = await api().get("/torneos/trayectoria").set(bearer(ana.token));
    expect(historial.body.data).toEqual([expect.objectContaining({ torneoId: id, puestoFinal: 1, companero: "J1b" })]);
  });

  it("quien organiza pone la cuenta directamente, por nombre de usuario", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const ana = await createPlayer("ana");
    const codigo = await pedirCodigo(orga, id, parejas[0], 1);
    const res = await api().put(`${plaza(id, parejas[0], 1)}/cuenta`).set(bearer(orga.token)).send({ username: "ANA" });
    expect(res.status).toBe(200);
    expect((await jugadoresDe(orga, id, parejas[0]))[1]).toEqual({ userId: ana.id, nombre: "ana" });
    // El código que hubiera deja de valer
    expect((await mirar(ana, id, codigo)).status).toBe(404);
    expect((await api().put(`${plaza(id, parejas[1], 0)}/cuenta`).set(bearer(orga.token)).send({ username: "ana" })).status).toBe(409);
    expect((await api().put(`${plaza(id, parejas[1], 0)}/cuenta`).set(bearer(orga.token)).send({ username: "nadie" })).status).toBe(404);
    expect((await api().put(`${plaza(id, parejas[1], 0)}/cuenta`).set(bearer(ana.token)).send({ username: "ana" })).status).toBe(403);
  });

  it("una plaza con cuenta no admite código ni otra cuenta hasta que se le quita", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const ana = await createPlayer("ana");
    await createPlayer("luis");
    await reclamar(ana, id, await pedirCodigo(orga, id, parejas[0]));

    const ocupada = await post(orga, `${plaza(id, parejas[0], 0)}/codigo`);
    expect(ocupada.status).toBe(409);
    expect(ocupada.body.error.code).toBe("PLAZA_CON_CUENTA");
    expect((await api().put(`${plaza(id, parejas[0], 0)}/cuenta`).set(bearer(orga.token)).send({ username: "luis" })).status).toBe(409);

    expect((await api().delete(`${plaza(id, parejas[0], 0)}/cuenta`).set(bearer(ana.token))).status).toBe(403);
    expect((await api().delete(`${plaza(id, parejas[0], 0)}/cuenta`).set(bearer(orga.token))).status).toBe(200);
    expect((await jugadoresDe(orga, id, parejas[0]))[0]).toEqual({ userId: null, nombre: "ana" });
    expect((await ver(ana, id)).miParejaId).toBeNull();
  });

  it("las plazas de un equipo inscrito no se tocan: son las del equipo", async () => {
    const orga = await organizador();
    const id = (await crearTorneo(orga)).body.data.id as string;
    const { equipoId } = await equipo("ana", "pablo");
    const parejaId = (await post(orga, `/torneos/${id}/parejas/equipo`, { equipoId })).body.data.id;
    const res = await api().delete(`${plaza(id, parejaId, 0)}/cuenta`).set(bearer(orga.token));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("PLAZA_DE_EQUIPO");
  });

  it("todo queda en el historial", async () => {
    const { orga, id, parejas } = await torneoManual(2);
    const ana = await createPlayer("ana");
    await reclamar(ana, id, await pedirCodigo(orga, id, parejas[0]));
    await api().delete(`${plaza(id, parejas[0], 0)}/cuenta`).set(bearer(orga.token));
    await api().put(`${plaza(id, parejas[0], 0)}/cuenta`).set(bearer(orga.token)).send({ username: "ana" });
    const eventos = (await api().get(`/torneos/${id}/historial`).set(bearer(orga.token))).body.data;
    expect(eventos.slice(0, 3).map((e: any) => e.tipo)).toEqual(["plaza_asignada", "plaza_liberada", "plaza_reclamada"]);
    expect(eventos[2]).toMatchObject({ parejaId: parejas[0], actor: { nombre: "ana" }, antes: { nombre: "J1a" }, despues: { nombre: "ana" } });
  });
});
