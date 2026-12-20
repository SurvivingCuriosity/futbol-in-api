import { EquipoModel } from "@/modules/Equipos/equipo.model";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, bearer, clearPushes, createPlayer, registerDevice, sentPushes } from "./helpers";

// Ningún test sube ficheros reales al almacenamiento
// El almacenamiento falla cuando un test lo pide (credenciales caducadas, servicio caído)
const almacenamiento = vi.hoisted(() => ({ falla: false }));
afterEach(() => {
  almacenamiento.falla = false;
});
vi.mock("@/infra/gcp_storage.service", () => ({
  bucket: { file: () => ({ save: vi.fn(async () => {
        if (almacenamiento.falla) throw Object.assign(new Error("invalid_grant"), { status: 400 });
      }), delete: vi.fn(async () => {}) }) },
  getAvatarUrl: async (ruta?: string | null) => (ruta ? `https://cdn.test/${ruta}` : null),
  getSignedReadUrl: async (ruta: string) => `https://cdn.test/${ruta}`,
}));

const COLOR = "#E5484D";
type Jugador = Awaited<ReturnType<typeof createPlayer>>;

const crear = (de: Jugador, cuerpo: Record<string, unknown> = {}) =>
  api()
    .post("/equipos")
    .set(bearer(de.token))
    .send({ nombre: "Los Zurdos", color: COLOR, ...cuerpo });
const mios = async (de: Jugador) =>
  (await api().get("/equipos").set(bearer(de.token))).body.data as any[];
const accion = (de: Jugador, id: string, verbo: string) =>
  api().post(`/equipos/${id}/${verbo}`).set(bearer(de.token));

describe("POST /equipos", () => {
  it("crea un equipo pendiente con el compañero invitado", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");

    const res = await crear(ana, { companero: "pablo" });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      nombre: "Los Zurdos",
      color: COLOR,
      estado: "pendiente",
      fotoUrl: null,
      soyCreador: true,
      jugadores: [
        { userId: ana.id, nombre: "ana" },
        { userId: pablo.id, nombre: "pablo" },
      ],
    });
    expect(res.body.data.tokenUnion).toEqual(expect.any(String));
  });

  it("el invitado lo ve como pendiente de su respuesta y sin el código de unión", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    await crear(ana, { companero: "pablo" });

    const [equipo] = await mios(pablo);

    expect(equipo).toMatchObject({ estado: "pendiente", pendienteDeMi: true, soyCreador: false });
    expect(equipo.tokenUnion).toBeUndefined();
  });

  it("se puede crear sin compañero, para unirlo después por QR", async () => {
    const ana = await createPlayer("ana");
    const res = await crear(ana);
    expect(res.status).toBe(200);
    expect(res.body.data.jugadores).toHaveLength(1);
  });

  it.each([
    ["el nombre es demasiado corto", { nombre: "a" }],
    ["el color no es de la paleta", { color: "#123456" }],
  ])("rechaza con 400 si %s", async (_, cuerpo) => {
    const ana = await createPlayer("ana");
    expect((await crear(ana, cuerpo)).status).toBe(400);
  });

  it("no deja hacer equipo con uno mismo", async () => {
    const ana = await createPlayer("ana");
    const res = await crear(ana, { companero: "ana" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("EQUIPO_CONTIGO_MISMO");
  });

  it("responde 404 si el compañero no existe", async () => {
    const ana = await createPlayer("ana");
    expect((await crear(ana, { companero: "nadie" })).status).toBe(404);
  });

  it("responde 404 si hay un bloqueo entre los dos, sin revelar el motivo", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    await api().post(`/bloqueos/${ana.id}`).set(bearer(pablo.token));
    expect((await crear(ana, { companero: "pablo" })).status).toBe(404);
  });

  it("no permite un segundo equipo con el mismo compañero, lo cree quien lo cree", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    await crear(ana, { companero: "pablo" });

    const res = await crear(pablo, { companero: "ana", nombre: "Otro nombre" });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EQUIPO_DUPLICADO");
  });

  it("permite tener equipos con compañeros distintos", async () => {
    const ana = await createPlayer("ana");
    await createPlayer("pablo");
    await createPlayer("luis");
    await crear(ana, { companero: "pablo" });
    expect((await crear(ana, { companero: "luis" })).status).toBe(200);
    expect(await mios(ana)).toHaveLength(2);
  });

  it("exige iniciar sesión", async () => {
    expect((await api().post("/equipos").send({ nombre: "X", color: COLOR })).status).toBe(401);
  });
});

describe("responder a la invitación", () => {
  const invitado = async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const id = (await crear(ana, { companero: "pablo" })).body.data.id as string;
    return { ana, pablo, id };
  };

  it("al aceptar, el equipo queda activo y deja de tener código de unión", async () => {
    const { ana, pablo, id } = await invitado();

    const res = await accion(pablo, id, "aceptar");

    expect(res.status).toBe(200);
    expect(res.body.data.estado).toBe("activo");
    const [equipo] = await mios(ana);
    expect(equipo).toMatchObject({ estado: "activo", pendienteDeMi: false });
    expect(equipo.tokenUnion).toBeUndefined();
  });

  it("solo puede aceptar el invitado", async () => {
    const { ana, id } = await invitado();
    const luis = await createPlayer("luis");
    expect((await accion(ana, id, "aceptar")).status).toBe(404);
    expect((await accion(luis, id, "aceptar")).status).toBe(404);
  });

  it("al rechazar, el equipo desaparece para los dos", async () => {
    const { ana, pablo, id } = await invitado();

    expect((await accion(pablo, id, "rechazar")).status).toBe(200);

    expect(await mios(ana)).toEqual([]);
    expect(await mios(pablo)).toEqual([]);
  });

  it("tras un rechazo se puede volver a invitar a la misma persona", async () => {
    const { ana, pablo, id } = await invitado();
    await accion(pablo, id, "rechazar");
    expect((await crear(ana, { companero: "pablo" })).status).toBe(200);
  });
});

describe("equipo con un compañero sin cuenta", () => {
  const unirse = (de: Jugador, token: string) => api().post("/equipos/unirse").set(bearer(de.token)).send({ token });

  it("queda activo desde el principio, con el nombre del compañero y un código para cuando tenga cuenta", async () => {
    const ana = await createPlayer("ana");

    const res = await crear(ana, { companeroSinCuenta: "Pablo el del bar" });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      estado: "activo",
      soyCreador: true,
      tokenUnion: expect.any(String),
      jugadores: [{ userId: ana.id, nombre: "ana" }, { userId: null, nombre: "Pablo el del bar" }],
    });
  });

  it("no admite a la vez un compañero con cuenta y otro sin ella", async () => {
    const ana = await createPlayer("ana");
    await createPlayer("pablo");
    expect((await crear(ana, { companero: "pablo", companeroSinCuenta: "Pablo" })).status).toBe(400);
  });

  it("solo se puede tener uno a la vez; al unirse el compañero se puede crear otro", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const { tokenUnion } = (await crear(ana, { companeroSinCuenta: "Pablo" })).body.data;

    const segundo = await crear(ana, { nombre: "Otro", companeroSinCuenta: "Marta" });
    expect(segundo.status).toBe(409);
    expect(segundo.body.error.code).toBe("EQUIPO_SIN_CUENTA_LIMITE");

    await unirse(pablo, tokenUnion);
    expect((await crear(ana, { nombre: "Otro", companeroSinCuenta: "Marta" })).status).toBe(200);
  });

  it("quien abre el código ve de quién es el equipo y qué plaza va a ocupar", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const { tokenUnion } = (await crear(ana, { companeroSinCuenta: "Pablo el del bar" })).body.data;

    const res = await api().get(`/equipos/invitacion/${tokenUnion}`).set(bearer(pablo.token));

    expect(res.body.data).toMatchObject({ nombre: "Los Zurdos", creador: { nombre: "ana" }, plaza: "Pablo el del bar" });
  });

  it("el compañero ocupa su plaza con el código, que deja de valer: nadie más puede usarlo", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const luis = await createPlayer("luis");
    const { id, tokenUnion } = (await crear(ana, { companeroSinCuenta: "Pablo el del bar" })).body.data;

    const res = await unirse(pablo, tokenUnion);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ estado: "activo", jugadores: [{ userId: ana.id }, { userId: pablo.id, nombre: "pablo" }] });
    expect((await unirse(luis, tokenUnion)).status).toBe(404);
    const guardado = await EquipoModel.findById(id).lean();
    expect(guardado!.tokenUnion).toBeUndefined();
    expect((await mios(ana))[0].tokenUnion).toBeUndefined();
  });

  it("no deja acabar con dos equipos de la misma pareja, ni unirse al equipo propio", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const yaJuntos = (await crear(ana, { companero: "pablo" })).body.data;
    await accion(pablo, yaJuntos.id, "aceptar");
    const { tokenUnion } = (await crear(ana, { nombre: "Otro", companeroSinCuenta: "Pablo" })).body.data;

    expect((await unirse(pablo, tokenUnion)).body.error.code).toBe("EQUIPO_DUPLICADO");
    expect((await unirse(ana, tokenUnion)).body.error.code).toBe("EQUIPO_CONTIGO_MISMO");
  });

  it("al disolverlo el código deja de valer", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const { id, tokenUnion } = (await crear(ana, { companeroSinCuenta: "Pablo" })).body.data;

    await api().delete(`/equipos/${id}`).set(bearer(ana.token));

    expect((await unirse(pablo, tokenUnion)).status).toBe(404);
  });
});

describe("POST /equipos/unirse (QR)", () => {
  const unirse = (de: Jugador, token: string) =>
    api().post("/equipos/unirse").set(bearer(de.token)).send({ token });

  it("quien escanea el código pasa a ser el compañero y el equipo queda activo", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const { tokenUnion } = (await crear(ana)).body.data;

    const res = await unirse(pablo, tokenUnion);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      estado: "activo",
      jugadores: [{ userId: ana.id }, { userId: pablo.id }],
    });
  });

  it("antes de unirse se puede ver de quién es la invitación, sin datos de más", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const { tokenUnion } = (await crear(ana)).body.data;

    const res = await api().get(`/equipos/invitacion/${tokenUnion}`).set(bearer(pablo.token));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ nombre: "Los Zurdos", color: COLOR, fotoUrl: null, creador: { nombre: "ana", imagen: null }, plaza: null });
  });

  it("una invitación ya usada o inventada responde 404", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const { tokenUnion } = (await crear(ana)).body.data;
    await unirse(pablo, tokenUnion);

    for (const token of [tokenUnion, "codigo-que-no-existe"]) {
      const res = await api().get(`/equipos/invitacion/${token}`).set(bearer(pablo.token));
      expect(res.status).toBe(404);
    }
  });

  it("el código solo sirve una vez", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const luis = await createPlayer("luis");
    const { tokenUnion } = (await crear(ana)).body.data;
    await unirse(pablo, tokenUnion);
    expect((await unirse(luis, tokenUnion)).status).toBe(404);
  });

  it("el creador no puede unirse a su propio equipo", async () => {
    const ana = await createPlayer("ana");
    const { tokenUnion } = (await crear(ana)).body.data;
    expect((await unirse(ana, tokenUnion)).status).toBe(400);
  });

  it("si el equipo ya tiene un invitado, otra persona no puede usar el código", async () => {
    const ana = await createPlayer("ana");
    await createPlayer("pablo");
    const luis = await createPlayer("luis");
    const { tokenUnion } = (await crear(ana, { companero: "pablo" })).body.data;
    expect((await unirse(luis, tokenUnion)).status).toBe(409);
  });

  it("no crea por QR un segundo equipo con el mismo compañero", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    await accion(pablo, (await crear(ana, { companero: "pablo" })).body.data.id, "aceptar");
    const { tokenUnion } = (await crear(ana, { nombre: "Segundo" })).body.data;

    const res = await unirse(pablo, tokenUnion);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EQUIPO_DUPLICADO");
  });
});

describe("editar y disolver", () => {
  const activo = async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const id = (await crear(ana, { companero: "pablo" })).body.data.id as string;
    await accion(pablo, id, "aceptar");
    return { ana, pablo, id };
  };

  it("cualquiera de los dos puede cambiar nombre y color", async () => {
    const { pablo, id } = await activo();
    const res = await api()
      .patch(`/equipos/${id}`)
      .set(bearer(pablo.token))
      .send({ nombre: "Los Diestros", color: "#3E63DD" });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ nombre: "Los Diestros", color: "#3E63DD" });
  });

  it("alguien de fuera no puede ver ni editar el equipo", async () => {
    const { id } = await activo();
    const luis = await createPlayer("luis");
    expect((await api().get(`/equipos/${id}`).set(bearer(luis.token))).status).toBe(404);
    expect(
      (await api().patch(`/equipos/${id}`).set(bearer(luis.token)).send({ nombre: "Hackeado" })).status
    ).toBe(404);
  });

  it("si el almacenamiento falla, lo dice como fallo del servidor", async () => {
    const ana = await createPlayer("ana");
    await createPlayer("pablo");
    const id = (await crear(ana, { companero: "pablo" })).body.data.id;
    almacenamiento.falla = true;
    const res = await api()
      .put(`/equipos/${id}/foto`)
      .set(bearer(ana.token))
      .attach("file", Buffer.from("imagen"), { filename: "foto.png", contentType: "image/png" });
    almacenamiento.falla = false;
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("ALMACENAMIENTO_NO_DISPONIBLE");
  });

  it("guarda la foto subida y devuelve su dirección", async () => {
    const { ana, id } = await activo();
    const res = await api()
      .put(`/equipos/${id}/foto`)
      .set(bearer(ana.token))
      .attach("file", Buffer.from("imagen"), { filename: "foto.png", contentType: "image/png" });
    expect(res.status).toBe(200);
    expect(res.body.data.fotoUrl).toMatch(new RegExp(`^https://cdn.test/equipos/${id}/.+\\.png$`));
  });

  it("rechaza un fichero que no es una imagen", async () => {
    const { ana, id } = await activo();
    const res = await api()
      .put(`/equipos/${id}/foto`)
      .set(bearer(ana.token))
      .attach("file", Buffer.from("texto"), { filename: "a.txt", contentType: "text/plain" });
    expect(res.status).toBe(400);
  });

  it("al disolverlo deja de aparecer, se conserva guardado y se puede crear otro igual", async () => {
    const { ana, pablo, id } = await activo();

    expect((await api().delete(`/equipos/${id}`).set(bearer(pablo.token))).status).toBe(200);

    expect(await mios(ana)).toEqual([]);
    expect((await EquipoModel.findById(id))?.estado).toBe("disuelto");
    expect((await crear(ana, { companero: "pablo" })).status).toBe(200);
  });
});

describe("GET /equipos/jugadores (buscar compañero)", () => {
  const buscar = (de: Jugador, q: string) =>
    api().get("/equipos/jugadores").query({ q }).set(bearer(de.token));

  it("encuentra jugadores por el principio de su nombre, sin distinguir mayúsculas, y solo da lo que se enseña", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    await createPlayer("paula");
    await createPlayer("marta");

    const res = await buscar(ana, "PA");

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { id: pablo.id, nombre: "pablo", imagen: null },
      { id: expect.any(String), nombre: "paula", imagen: null },
    ]);
  });

  it("no me ofrece a mí mismo", async () => {
    const ana = await createPlayer("ana");
    await createPlayer("anabel");
    const res = await buscar(ana, "ana");
    expect(res.body.data.map((j: any) => j.nombre)).toEqual(["anabel"]);
  });

  it("no enseña a quien me ha bloqueado ni a quien he bloqueado", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    await api().post(`/bloqueos/${pablo.id}`).set(bearer(ana.token));
    expect((await buscar(ana, "pab")).body.data).toEqual([]);
    expect((await buscar(pablo, "ana")).body.data).toEqual([]);
  });

  it("trata el texto como texto: los símbolos no son comodines", async () => {
    const ana = await createPlayer("ana");
    await createPlayer("pablo");
    expect((await buscar(ana, ".*")).body.data).toEqual([]);
  });

  it("pide al menos 2 letras y exige sesión", async () => {
    const ana = await createPlayer("ana");
    expect((await buscar(ana, "p")).status).toBe(400);
    expect((await api().get("/equipos/jugadores").query({ q: "pa" })).status).toBe(401);
  });
});

describe("POST /equipos/:id/invitar", () => {
  const invitar = (de: Jugador, id: string, companero: string) =>
    api().post(`/equipos/${id}/invitar`).set(bearer(de.token)).send({ companero });

  it("la invitación llega al móvil del invitado, al crear el equipo o al invitar después", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const marta = await createPlayer("marta");
    const tokens = [await registerDevice(pablo), await registerDevice(marta)];
    await registerDevice(ana);
    await clearPushes();

    const conPablo = (await crear(ana, { companero: "pablo" })).body.data.id;
    const sola = (await crear(ana, { nombre: "Doble Pared" })).body.data.id;
    await invitar(ana, sola, "marta");

    const enviados = (await sentPushes()).filter((p) => p.data.tipo === "equipo_invitacion");
    expect(enviados.map((p) => p.to)).toEqual(tokens);
    expect(enviados[0]).toMatchObject({
      title: "ana te invita a su equipo",
      body: "Los Zurdos · Entra para aceptar o rechazar",
      channelId: "torneos",
      data: { v: 1, tipo: "equipo_invitacion", equipoId: conPablo, url: "/equipos" },
    });
    expect(enviados[1]).toMatchObject({ body: "Doble Pared · Entra para aceptar o rechazar", data: { equipoId: sola } });
  });

  it("un equipo sin compañero puede invitar a un jugador, que lo ve pendiente de su respuesta", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    const { id } = (await crear(ana)).body.data;

    const res = await invitar(ana, id, "pablo");

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ estado: "pendiente", jugadores: [{ userId: ana.id }, { userId: pablo.id, nombre: "pablo" }] });
    expect(await mios(pablo)).toMatchObject([{ id, pendienteDeMi: true }]);
  });

  it("con alguien ya invitado no se invita a otro: antes hay que retirar la invitación", async () => {
    const ana = await createPlayer("ana");
    await createPlayer("pablo");
    await createPlayer("marta");
    const { id } = (await crear(ana, { companero: "pablo" })).body.data;
    const res = await invitar(ana, id, "marta");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EQUIPO_CON_INVITADO");
  });

  it("solo invita quien creó el equipo", async () => {
    const ana = await createPlayer("ana");
    const pablo = await createPlayer("pablo");
    await createPlayer("marta");
    const { id } = (await crear(ana)).body.data;
    expect((await invitar(pablo, id, "marta")).status).toBe(404);
  });

  it("aplica las mismas reglas que al crear: ni uno mismo, ni desconocidos, ni un compañero repetido", async () => {
    const ana = await createPlayer("ana");
    await createPlayer("pablo");
    await crear(ana, { companero: "pablo" });
    const { id } = (await crear(ana, { nombre: "Otro" })).body.data;

    expect((await invitar(ana, id, "ana")).body.error.code).toBe("EQUIPO_CONTIGO_MISMO");
    expect((await invitar(ana, id, "nadie")).body.error.code).toBe("JUGADOR_NO_ENCONTRADO");
    expect((await invitar(ana, id, "pablo")).body.error.code).toBe("EQUIPO_DUPLICADO");
  });
});
