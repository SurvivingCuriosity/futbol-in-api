import { falloAlmacenamiento } from "@/utils/almacenamiento";
import { TORNEOS } from "@/config/torneos";
import { bucket, getAvatarUrl } from "@/infra/gcp_storage.service";
import { EquipoDoc, EquipoModel, EstadoEquipo } from "@/modules/Equipos/equipo.model";
import { FutbolinModel } from "@/modules/Futbolines/futbolin.model";
import { USERNAME_COLLATION, UserDoc, UserModel } from "@/modules/User/user.model";
import { ApiError, apiError } from "@/utils/ApiError";
import { Error as MongooseError } from "mongoose";
import { isElevatedRole } from "@/utils/authz";
import bcrypt from "bcrypt";
import { randomBytes, randomInt } from "node:crypto";
import { v4 as uuidv4 } from "uuid";
import {
  aplicarResultado,
  generarCuadro,
  generarCuadroDoble,
  noPresentado,
  ordenarClasificados,
  retirarPareja,
  formatoDePartido,
  validarJuegos,
  esFinal,
} from "./motor/cuadro";
import { TorneoNotifier } from "@/modules/Notificaciones/torneo.notifier";
import { pasosDe } from "./motor/pasos";
import { clasificarGrupo, generarGrupos } from "./motor/grupos";
import { asignarMesas } from "./motor/mesas";
import { EstadoPartido, Fase, Formato, Formatos, Juego, Partido } from "./motor/tipos";
import {
  MODOS_EN_PRIVADO,
  ParejaDoc,
  ParejaTorneoModel,
  PartidoDoc,
  PartidoTorneoModel,
  TorneoDoc,
  TorneoEventoModel,
  TorneoModel,
} from "./torneo.models";
import {
  ApuntarseBody,
  CrearTorneoBody,
  ListarQuery,
  CabezasBody,
  EditarParejaBody,
  EditarTorneoBody,
  ParejaEquipoBody,
  ParejaManualBody,
  SortearBody,
  maxGrupos,
} from "./torneo.schemas";

type Rol = "creador" | "organizador" | "arbitro";
type Categoria = TorneoDoc["categorias"][number];
const ORGANIZA: Rol[] = ["creador", "organizador"];
const ARBITRA: Rol[] = ["creador", "organizador", "arbitro"];

const noEncontrado = () => apiError(404, "Torneo no encontrado", "TORNEO_NO_ENCONTRADO");
const igual = (a: unknown, b: unknown) => !!a && !!b && String(a) === String(b);
const str = (v: unknown) => (v ? String(v) : null);
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ————— Permisos ————— */

const rolDe = (torneo: TorneoDoc, user?: UserDoc | null): Rol | null => {
  if (!user) return null;
  if (igual(torneo.creadorId, user._id) || isElevatedRole(user.role)) return "creador";
  return (torneo.colaboradores.find((c) => igual(c.userId, user._id))?.rol as Rol) ?? null;
};

const exigir = (torneo: TorneoDoc, user: UserDoc, roles: Rol[]) => {
  const rol = rolDe(torneo, user);
  if (!rol || !roles.includes(rol)) {
    throw apiError(403, "No tienes permiso para hacer esto en el torneo", "TORNEO_SIN_PERMISO");
  }
};

const categoriaDe = (torneo: TorneoDoc, categoriaId?: string): Categoria => {
  const cat = categoriaId
    ? torneo.categorias.find((c) => igual(c._id, categoriaId))
    : torneo.categorias[0];
  if (!cat) throw apiError(404, "Categoría no encontrada", "CATEGORIA_NO_ENCONTRADA");
  return cat;
};

/** Composición de los grupos de una categoría, como identificadores de pareja */
const gruposDe = (cat: Categoria) =>
  (cat.grupos as unknown as unknown[][]).map((ids) => ids.map(String));

/* ————— Bloqueo por torneo ————— */

/**
 * Ejecuta `fn` con el torneo reservado: dos operaciones sobre el mismo torneo
 * nunca se mezclan (dos resultados a la vez escribirían el mismo partido
 * siguiente y uno se perdería). Funciona con varias instancias de la API
 * porque la reserva vive en la base de datos y caduca sola.
 * Al terminar bien, guarda el torneo y sube su versión.
 */
/** Torneos que aún se pueden jugar: ni terminados ni cancelados */
const ABIERTOS = ["inscripcion", "en_curso"];
const ocupado = () => apiError(503, "El torneo está ocupado, inténtalo de nuevo", "TORNEO_OCUPADO");

/** Avisos al móvil que esperan a que se suelte el torneo: mandarlos no debe hacer esperar a los demás */
const pendientes = new WeakMap<TorneoDoc, (() => Promise<unknown>)[]>();
const luego = (torneo: TorneoDoc, aviso: () => Promise<unknown>) => {
  const cola = pendientes.get(torneo);
  return cola ? void cola.push(aviso) : aviso();
};

const conBloqueo = async (
  id: string,
  fn: (torneo: TorneoDoc) => Promise<void>
): Promise<TorneoDoc> => {
  const mia = uuidv4();
  let torneo: TorneoDoc | null = null;
  for (let intento = 0; intento < 100 && !torneo; intento++) {
    const ahora = new Date();
    torneo = await TorneoModel.findOneAndUpdate(
      { _id: id, $or: [{ bloqueoHasta: null }, { bloqueoHasta: { $lt: ahora } }] },
      { $set: { bloqueoHasta: new Date(ahora.getTime() + TORNEOS.BLOQUEO_MS), bloqueoDe: mia } },
      { new: true }
    );
    if (!torneo) {
      if (!(await TorneoModel.exists({ _id: id }))) throw noEncontrado();
      await esperar(50);
    }
  }
  if (!torneo) throw ocupado();

  // Solo guarda y suelta quien sigue teniendo la reserva: si caducó y ya es de otra operación, no se le pisa
  torneo.$where = { bloqueoDe: mia };
  const avisos: (() => Promise<unknown>)[] = [];
  pendientes.set(torneo, avisos);
  try {
    if (torneo.estado === "cancelado") throw apiError(409, "Este torneo está cancelado", "TORNEO_CANCELADO");
    await fn(torneo);
    torneo.version += 1;
    torneo.set({ bloqueoHasta: null, bloqueoDe: null });
    await torneo.save();
  } catch (err) {
    await TorneoModel.updateOne({ _id: id, bloqueoDe: mia }, { $set: { bloqueoHasta: null, bloqueoDe: null } });
    throw err instanceof MongooseError.DocumentNotFoundError ? ocupado() : err;
  } finally {
    pendientes.delete(torneo);
    torneo.$where = {};
  }
  for (const aviso of avisos) await aviso();
  return torneo;
};

/* ————— Puente con el motor ————— */

/** Guarda cuántas pasan de cada grupo; "todas" no es un número */
const ponerPasan = (cat: { pasan?: number | null; pasanTodas?: boolean | null }, pasan?: number | "todas") => {
  cat.pasanTodas = pasan === "todas";
  cat.pasan = typeof pasan === "number" ? pasan : undefined;
};

/** La categoría tal como llega, con "pasan todas" pasado a como se guarda */
const categoriaGuardable = (c: CrearTorneoBody["categoria"]) => ({
  ...c,
  pasan: typeof c.pasan === "number" ? c.pasan : undefined,
  pasanTodas: c.pasan === "todas",
  // En doble eliminación el tercero sale del cuadro de perdedores
  tercerPuesto: c.eliminacion === "simple" && c.tercerPuesto,
  repesca: c.eliminacion === "doble" && c.formato === "grupos_eliminatoria" && c.repesca,
});

/** El cuadro de una categoría; `repesca` solo se usa en doble eliminación */
const cuadroDe = (cat: Categoria, parejas: string[], repesca: string[] = []) =>
  cat.eliminacion === "doble"
    ? generarCuadroDoble(parejas, { repesca })
    : generarCuadro(parejas, { tercerPuesto: cat.tercerPuesto });

/** Lo opcional de una categoría, vacío: base para sustituir un formato por otro */
const FORMATO_VACIO = {
  plazas: undefined,
  numGrupos: undefined,
  pasan: undefined,
  pasanTodas: false,
  formatoGrupos: undefined,
  formatoSemifinal: undefined,
  formatoFinal: undefined,
};

const formatosDe = (cat: Categoria): Formatos => ({
  cuadro: cat.formatoCuadro as Formato,
  grupos: cat.formatoGrupos as Formato | undefined,
  semifinal: cat.formatoSemifinal as Formato | undefined,
  final: cat.formatoFinal as Formato | undefined,
});

const aMotor = (d: PartidoDoc, id: string = d.clave): Partido => ({
  id,
  fase: d.fase as Fase,
  grupo: d.grupo ?? undefined,
  cuadro: (d.cuadro as Partido["cuadro"]) ?? undefined,
  ronda: d.ronda,
  posicion: d.posicion,
  parejaA: str(d.parejaA),
  parejaB: str(d.parejaB),
  ausente: (d.ausente as Partido["ausente"]) ?? undefined,
  siguienteGanador: d.siguienteGanador
    ? { partido: d.siguienteGanador.partido, lado: d.siguienteGanador.lado as "A" | "B" }
    : undefined,
  siguientePerdedor: d.siguientePerdedor
    ? { partido: d.siguientePerdedor.partido, lado: d.siguientePerdedor.lado as "A" | "B" }
    : undefined,
  estado: d.estado as EstadoPartido,
  juegos: d.juegos.map((j) => ({ a: j.a!, b: j.b! })),
  ganador: str(d.ganador),
  mesa: d.mesa ?? null,
  terminadoEn: d.terminadoEn ?? undefined,
});

/** Lo único que el motor cambia en un partido ya creado */
const CAMBIANTES = [
  "parejaA", "parejaB", "ausente", "estado", "juegos", "ganador", "mesa", "terminadoEn",
] as const;
const cambios = (p: Partido) =>
  Object.fromEntries(CAMBIANTES.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));

/** Las reglas del motor que no se cumplen son un error de quien llama, no del servidor */
const motor = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw apiError(400, (err as Error).message, "JUGADA_NO_VALIDA");
  }
};

const partidosDe = (torneo: TorneoDoc, cat: Categoria) =>
  PartidoTorneoModel.find({ torneoId: torneo._id, categoriaId: cat._id });

/** Aplica una función del motor a los partidos de una categoría y guarda lo que cambie */
const mutar = async (
  torneo: TorneoDoc,
  cat: Categoria,
  fn: (partidos: Partido[]) => Partido[]
) => {
  const docs = await partidosDe(torneo, cat);
  const antes = docs.map((d) => aMotor(d));
  const despues = motor(() => fn(antes));

  const ops: object[] = [];
  for (const p of despues) {
    const i = antes.findIndex((a) => a.id === p.id);
    if (i === -1) {
      const { id, ...resto } = p;
      ops.push({
        insertOne: { document: { torneoId: torneo._id, categoriaId: cat._id, clave: id, ...resto } },
      });
    } else if (JSON.stringify(cambios(antes[i])) !== JSON.stringify(cambios(p))) {
      ops.push({ updateOne: { filter: { _id: docs[i]._id }, update: { $set: cambios(p) } } });
    }
  }
  if (ops.length) await PartidoTorneoModel.bulkWrite(ops as never);
};

const registrar = (
  torneo: TorneoDoc,
  actor: UserDoc | null,
  tipo: string,
  datos: { partidoId?: unknown; parejaId?: unknown; antes?: unknown; despues?: unknown } = {}
) => TorneoEventoModel.create({ torneoId: torneo._id, actorId: actor?._id ?? null, tipo, ...datos });

/** Llama a las mesas libres los siguientes partidos jugables de todo el torneo */
/** @param saltar partido que esta vez no se llama: el que se acaba de devolver a la cola */
const llamarMesas = async (torneo: TorneoDoc, saltar?: string) => {
  if (torneo.estado !== "en_curso" || torneo.pausado) return;
  // shortcut: lee todos los partidos del torneo en cada cambio; con cientos de
  // parejas conviene leer solo los pendientes y los que ocupan mesa.
  const docs = await PartidoTorneoModel.find({ torneoId: torneo._id });
  const antes = docs.map((d) => aMotor(d, String(d._id)));
  const despues = asignarMesas(antes.filter((p) => p.id !== saltar), {
    mesas: torneo.mesas.map((m) => m.numero),
    descansoMs: torneo.descansoMin * 60_000,
    ahora: Date.now(),
  });
  const yaLlamados = new Set(antes.filter((p) => p.estado === "llamado").map((p) => p.id));
  const llamados = despues.filter((p) => p.estado === "llamado" && !yaLlamados.has(p.id));
  if (!llamados.length) return;

  await PartidoTorneoModel.bulkWrite(
    llamados.map((p) => ({
      updateOne: {
        filter: { _id: p.id },
        update: { $set: { estado: "llamado", mesa: p.mesa, llamadoEn: new Date() } },
      },
    }))
  );
  await TorneoEventoModel.insertMany(
    llamados.map((p) => ({
      torneoId: torneo._id,
      tipo: "llamada",
      partidoId: p.id,
      despues: { mesa: p.mesa },
    }))
  );
  await luego(torneo, () => TorneoNotifier.teToca(torneo, llamados.map((p) => p.id)));
};

/** Cierra las categorías cuyo cuadro ha terminado, reparte los puestos y llama a las mesas */
const trasCambio = async (torneo: TorneoDoc) => {
  for (const cat of torneo.categorias) {
    if (cat.fase !== "cuadro" && cat.fase !== "finalizada") continue;
    const cuadro = (await partidosDe(torneo, cat)).filter((p) => p.fase === "cuadro");
    if (!cuadro.length || cuadro.some((p) => p.estado !== "finalizado")) continue;

    const final = cuadro.find((p) => !p.siguienteGanador && p.clave !== "c-3")!;
    const tercero = cuadro.find((p) => p.clave === "c-3");
    const perdedor = (p: PartidoDoc) => (igual(p.ganador, p.parejaA) ? p.parejaB : p.parejaA);
    // Doble eliminación: tercera y cuarta son las dos últimas en caer del cuadro de perdedores
    const previo = (p?: PartidoDoc) =>
      p && cuadro.find((x) => x.cuadro === "perdedores" && x.siguienteGanador?.partido === p.clave);
    const ultimo = previo(final);
    const penultimo = previo(ultimo);
    const puestos = [
      final.ganador,
      perdedor(final),
      tercero ? tercero.ganador : ultimo && perdedor(ultimo),
      tercero ? perdedor(tercero) : penultimo && perdedor(penultimo),
    ];

    await ParejaTorneoModel.updateMany(
      { torneoId: torneo._id, categoriaId: cat._id },
      { $set: { puestoFinal: null } }
    );
    await Promise.all(
      puestos.map(
        (id, i) => id && ParejaTorneoModel.updateOne({ _id: id }, { $set: { puestoFinal: i + 1 } })
      )
    );
    cat.fase = "finalizada";
  }
  if (torneo.categorias.every((c) => c.fase === "finalizada")) torneo.estado = "finalizado";
  await llamarMesas(torneo);
};

/* ————— Lo que ven los clientes ————— */

const ORDEN_FASE = { grupos: 0, cuadro: 1 } as Record<string, number>;

const parejaDTO = async (p: ParejaDoc, organiza: boolean) => ({
  id: String(p._id),
  categoriaId: String(p.categoriaId),
  equipoId: str(p.equipoId),
  nombre: p.nombre,
  color: p.color,
  fotoUrl: await getAvatarUrl(p.foto),
  jugadores: p.jugadores.map((j) => ({ userId: str(j.userId), nombre: j.nombre })),
  cabezaDeSerie: p.cabezaDeSerie,
  estado: p.estado,
  puestoFinal: p.puestoFinal,
  // Quién ha pagado solo le importa a quien organiza
  ...(organiza && { pagado: p.pagado }),
});

const DIA_MS = 24 * 60 * 60 * 1000;
const limitesVida = (ahora = Date.now()) => ({
  fecha: new Date(ahora - TORNEOS.CADUCIDAD.DIAS_TRAS_FECHA * DIA_MS),
  cambio: new Date(ahora - TORNEOS.CADUCIDAD.DIAS_SIN_ACTIVIDAD * DIA_MS),
});
/**
 * Torneos que siguen vivos: con la fecha reciente o con algún cambio reciente. Los que nadie
 * terminó (se sortearon y se dejaron a medias) caducan solos en vez de quedarse para siempre.
 */
const vivo = () => {
  const { fecha, cambio } = limitesVida();
  return { $or: [{ fecha: { $gte: fecha } }, { updatedAt: { $gte: cambio } }] };
};
/** Lo mismo que `vivo`, sobre un torneo ya leído */
const abandonado = (t: TorneoDoc) => {
  const { fecha, cambio } = limitesVida();
  return ABIERTOS.includes(t.estado) && t.fecha < fecha && (t.get("updatedAt") as Date) < cambio;
};

const resumenDTO = async (t: TorneoDoc) => ({
  id: String(t._id),
  tipo: t.tipo,
  nombre: t.nombre,
  fecha: t.fecha,
  estado: t.estado,
  /** Sin terminar y sin movimiento desde hace semanas: ya no se anuncia como torneo en juego */
  abandonado: abandonado(t),
  visibilidad: t.visibilidad,
  cartelUrl: await getAvatarUrl(t.cartel),
  spot: t.spotId ? { id: String(t.spotId), nombre: t.spot?.nombre, ciudad: t.spot?.ciudad } : null,
  lugar: t.lugar?.nombre
    ? {
        nombre: t.lugar.nombre,
        direccion: t.lugar.direccion ?? undefined,
        lat: t.lugar.lat ?? undefined,
        lng: t.lugar.lng ?? undefined,
        googlePlaceId: t.lugar.googlePlaceId ?? undefined,
      }
    : null,
});

const colaboradoresDTO = async (torneo: TorneoDoc) => {
  const cuentas = await UserModel.find({ _id: { $in: torneo.colaboradores.map((c) => c.userId) } }, { name: 1 }).lean();
  return torneo.colaboradores.map((c) => ({
    userId: String(c.userId),
    nombre: cuentas.find((u) => igual(u._id, c.userId))?.name ?? "",
    rol: c.rol,
  }));
};

const detalleDTO = async (torneo: TorneoDoc, viewer?: UserDoc | null) => {
  const [parejas, partidos] = await Promise.all([
    ParejaTorneoModel.find({ torneoId: torneo._id }).sort({ createdAt: 1 }),
    PartidoTorneoModel.find({ torneoId: torneo._id }),
  ]);
  const rol = rolDe(torneo, viewer);
  const organiza = !!rol && ORGANIZA.includes(rol);
  const miPareja =
    viewer && parejas.find((p) => p.jugadores.some((j) => igual(j.userId, viewer._id)));

  partidos.sort(
    (x, y) =>
      ORDEN_FASE[x.fase] - ORDEN_FASE[y.fase] ||
      x.ronda - y.ronda ||
      x.posicion - y.posicion ||
      (x.grupo ?? 0) - (y.grupo ?? 0)
  );

  return {
    ...(await resumenDTO(torneo)),
    inscripcionAbierta: torneo.inscripcionAbierta,
    modosInscripcion: modosDe(torneo),
    pausado: torneo.pausado,
    version: torneo.version,
    mesas: torneo.mesas.map((m) => ({ numero: m.numero })),
    categorias: torneo.categorias.map((c) => ({
      id: String(c._id),
      nombre: c.nombre,
      formato: c.formato,
      fase: c.fase,
      numGrupos: c.numGrupos ?? null,
      pasan: c.pasanTodas ? ("todas" as const) : (c.pasan ?? null),
      plazas: c.plazas ?? null,
      formatoGrupos: c.formatoGrupos ?? null,
      formatoCuadro: c.formatoCuadro,
      formatoSemifinal: c.formatoSemifinal ?? null,
      formatoFinal: c.formatoFinal ?? null,
      tercerPuesto: c.tercerPuesto,
      eliminacion: c.eliminacion,
      repesca: c.repesca,
      grupos: gruposDe(c).map((ids, n) => ({
        parejas: ids,
        tabla: clasificarGrupo(
          ids,
          partidos
            .filter((p) => igual(p.categoriaId, c._id) && p.fase === "grupos" && p.grupo === n)
            .map((p) => aMotor(p))
        ),
      })),
    })),
    // Una solicitud sin aceptar solo la ven quien organiza y quien la pidió
    parejas: await Promise.all(
      parejas
        .filter((p) => p.estado !== "pendiente" || organiza || p === miPareja)
        .map((p) => parejaDTO(p, organiza))
    ),
    partidos: partidos.map((p) => ({
      ...aMotor(p, String(p._id)),
      // Lo que hay que ganar en este partido: cambia en semifinales y final si se configuró
      formato: formatoDePartido(
        aMotor(p),
        partidos.filter((x) => igual(x.categoriaId, p.categoriaId)),
        formatosDe(categoriaDe(torneo, String(p.categoriaId)))
      ),
      clave: p.clave,
      categoriaId: String(p.categoriaId),
      enviadoPor: str(p.enviadoPor),
      confirmarAntesDe: p.confirmarAntesDe ?? null,
      // Para la cuenta atrás de "no presentado" en la mesa de control
      llamadoEn: p.llamadoEn ?? null,
    })),
    miRol: rol,
    miParejaId: miPareja ? String(miPareja._id) : null,
    misAvisos: miPareja
      ? avisosDe(torneo, partidos.filter((p) => igual(p.categoriaId, miPareja.categoriaId)), parejas, miPareja._id)
      : [],
    ...(rol && { tokenSeguimiento: torneo.tokenSeguimiento }),
    // Lo que lleva el QR para apuntarse: solo quien organiza lo enseña
    ...(organiza && modosDe(torneo).includes("qr") && { codigoInscripcion: torneo.inscripcion!.codigo }),
    ...(rol && {
      colaboradores: await colaboradoresDTO(torneo),
    }),
  };
};

/**
 * Devuelve el torneo si quien lo pide puede verlo; si no, como si no existiera.
 * `restringido`: llega con el enlace a un torneo solo para participantes y no
 * participa, así que solo ve lo justo para apuntarse.
 */
const visible = async (id: string, viewer?: UserDoc | null, token?: string) => {
  const torneo = await TorneoModel.findById(id);
  if (!torneo) throw noEncontrado();
  const conEnlace = !!token && token === torneo.tokenSeguimiento;
  const dentro =
    !!rolDe(torneo, viewer) ||
    (!!viewer &&
      !!(await ParejaTorneoModel.exists({ torneoId: id, "jugadores.userId": viewer._id, estado: { $ne: "pendiente" } })));
  const entero =
    dentro || torneo.visibilidad === "publico" || (torneo.visibilidad === "privado" && conEnlace);
  if (!entero && !conEnlace) throw noEncontrado();
  return { torneo, restringido: !entero };
};

/** Las formas de apuntarse de un torneo; los de antes de poder elegir varias guardan una sola */
const modosDe = (t: TorneoDoc): string[] =>
  t.inscripcion!.modos?.length ? [...t.inscripcion!.modos] : [t.inscripcion!.modo ?? "manual"];

const codigoNuevo = () => randomBytes(12).toString("base64url");

const exigirModoValido = (visibilidad: string, modos: readonly string[]) => {
  if (visibilidad === "participantes" && !modos.every((m) => MODOS_EN_PRIVADO.includes(m))) {
    throw apiError(
      400,
      "Un torneo que solo ven sus participantes se apunta con QR o lo apuntas tú",
      "MODO_NO_VALIDO"
    );
  }
};

/* ————— Torneo ————— */

const mesas = (n: number) => Array.from({ length: n }, (_, i) => ({ numero: i + 1 }));

const crear = async (user: UserDoc, body: CrearTorneoBody) => {
  if (body.tipo === "grande" && !user.torneos?.grandes && !isElevatedRole(user.role)) {
    throw apiError(
      403,
      "Para crear torneos grandes escríbenos por Instagram",
      "TORNEO_GRANDE_NO_PERMITIDO"
    );
  }

  const spot = body.spotId
    ? await FutbolinModel.findById(body.spotId, { nombre: 1, ciudad: 1, location: 1 }).lean()
    : null;
  if (body.spotId && !spot) throw apiError(404, "Futbolín no encontrado", "SPOT_NO_ENCONTRADO");

  exigirModoValido(body.visibilidad, body.inscripcion.modos);
  const torneo = await TorneoModel.create({
    tipo: body.tipo,
    nombre: body.nombre,
    fecha: body.fecha,
    ...(spot && { spotId: spot._id, spot: { nombre: spot.nombre, ciudad: spot.ciudad } }),
    ...(body.lugar && { lugar: body.lugar }),
    location: spot?.location ?? { type: "Point", coordinates: [body.lugar!.lng, body.lugar!.lat] },
    visibilidad: body.visibilidad,
    inscripcion: {
      modos: body.inscripcion.modos,
      ...(body.inscripcion.modos.includes("contrasena") && {
        passwordHash: await bcrypt.hash(body.inscripcion.password!, 10),
      }),
      ...(body.inscripcion.modos.includes("qr") && { codigo: codigoNuevo() }),
    },
    creadorId: user._id,
    mesas: mesas(body.numMesas),
    tokenSeguimiento: randomBytes(12).toString("base64url"),
    categorias: [categoriaGuardable(body.categoria)],
  });
  await registrar(torneo, user, "torneo_creado");
  return detalleDTO(torneo, user);
};

const ver = async (id: string, viewer?: UserDoc | null, token?: string) => {
  const { torneo, restringido } = await visible(id, viewer, token);
  const dto = await detalleDTO(torneo, viewer);
  if (!restringido) return dto;
  // Sin parejas, partidos ni grupos: quién juega y cómo va es solo para quien participa
  return {
    ...dto,
    restringido: true,
    parejas: [],
    partidos: [],
    categorias: dto.categorias.map((c) => ({ ...c, grupos: [] })),
  };
};

const version = async (id: string, viewer?: UserDoc | null, token?: string) => ({
  version: (await visible(id, viewer, token)).torneo.version,
});

/** Torneos de bar los crea cualquiera; los grandes, solo las cuentas autorizadas */
const permisos = (user: UserDoc) => ({
  grandes: !!user.torneos?.grandes || isElevatedRole(user.role),
});

/**
 * Lo que le toca hacer a una pareja en un torneo, con nombres en vez de ids:
 * es lo que pinta la tarjeta de inicio y la del torneo (y lo que avisará el móvil).
 */
const avisosDe = (
  torneo: TorneoDoc,
  partidos: PartidoDoc[],
  parejas: { _id: unknown; nombre: string }[],
  miPareja: unknown
) => {
  if (torneo.estado !== "en_curso") return [];
  const nombre = (id: string | null) => parejas.find((p) => igual(p._id, id))?.nombre ?? null;
  const doc = (clave: string) => partidos.find((p) => p.clave === clave)!;
  const enviados = Object.fromEntries(
    partidos.filter((p) => p.enviadoPor).map((p) => [p.clave, String(p.enviadoPor)])
  );
  const base = { torneoId: String(torneo._id), torneo: torneo.nombre };

  return pasosDe(partidos.map((p) => aMotor(p)), String(miPareja), enviados).map((paso) => {
    if (!("partido" in paso)) return { ...base, ...paso };
    const { partido, ...resto } = paso;
    const d = doc(partido);
    return {
      ...base,
      ...resto,
      partidoId: String(d._id),
      ...("rival" in resto && { rival: nombre(resto.rival) }),
      ...("entre" in resto && { entre: resto.entre.map(nombre) }),
      ...(resto.tipo === "confirmar" && { confirmarAntesDe: d.confirmarAntesDe ?? null }),
      // A cuánto se juega, para no tener que preguntarlo en la mesa
      ...(resto.tipo === "te_toca" && {
        // Con una sola mesa no se dice cuál: es obvio, y sin número la tarjeta no la enseña
        ...(torneo.mesas.length === 1 && { mesa: null }),
        // La final se avisa de otra manera
        final: esFinal(aMotor(d), partidos.filter((x) => igual(x.categoriaId, d.categoriaId))),
        formato: formatoDePartido(aMotor(d), partidos, formatosDe(categoriaDe(torneo, String(d.categoriaId)))),
      }),
    };
  });
};

/** Los avisos de un jugador en todos los torneos que está jugando */
const avisos = async (user: UserDoc) => {
  const mias = await ParejaTorneoModel.find({ "jugadores.userId": user._id, estado: "activa" });
  const torneos = await TorneoModel.find({ _id: { $in: mias.map((p) => p.torneoId) }, estado: "en_curso", ...vivo() });
  const porTorneo = await Promise.all(
    torneos.map(async (t) => {
      const mia = mias.find((p) => igual(p.torneoId, t._id))!;
      const [partidos, parejas] = await Promise.all([
        PartidoTorneoModel.find({ torneoId: t._id, categoriaId: mia.categoriaId }),
        ParejaTorneoModel.find({ torneoId: t._id }, { nombre: 1 }).lean(),
      ]);
      return avisosDe(t, partidos, parejas, mia._id);
    })
  );
  return porTorneo.flat();
};

/**
 * Los torneos terminados que ha jugado un jugador, del más reciente al más
 * antiguo; con `equipoId`, solo los de ese equipo suyo.
 */
const trayectoria = async (user: UserDoc, equipoId?: string) => {
  const mias = await ParejaTorneoModel.find({ "jugadores.userId": user._id, ...(equipoId && { equipoId }) });
  const torneos = await TorneoModel.find({ _id: { $in: mias.map((p) => p.torneoId) }, estado: "finalizado" })
    .sort({ fecha: -1 })
    .limit(100);

  return Promise.all(
    torneos.map(async (t) => {
      const mia = mias.find((p) => igual(p.torneoId, t._id))!;
      const [parejas, jugados] = await Promise.all([
        ParejaTorneoModel.countDocuments({ torneoId: t._id, categoriaId: mia.categoriaId }),
        // Con juegos: las exenciones y los no presentados no son partidos jugados
        PartidoTorneoModel.find(
          { torneoId: t._id, estado: "finalizado", "juegos.0": { $exists: true }, $or: [{ parejaA: mia._id }, { parejaB: mia._id }] },
          { ganador: 1 }
        ).lean(),
      ]);
      return {
        torneoId: String(t._id),
        torneo: t.nombre,
        fecha: t.fecha,
        cartelUrl: await getAvatarUrl(t.cartel),
        equipoId: str(mia.equipoId),
        pareja: mia.nombre,
        companero: mia.jugadores.find((j) => !igual(j.userId, user._id))?.nombre ?? null,
        puestoFinal: mia.puestoFinal ?? null,
        parejas,
        jugados: jugados.length,
        ganados: jugados.filter((p) => igual(p.ganador, mia._id)).length,
      };
    })
  );
};

const mios = async (user: UserDoc) => {
  const jugados = await ParejaTorneoModel.distinct("torneoId", { "jugadores.userId": user._id });
  const torneos = await TorneoModel.find({
    $or: [
      { creadorId: user._id },
      { "colaboradores.userId": user._id },
      { _id: { $in: jugados } },
    ],
  })
    .sort({ fecha: -1 })
    .limit(100);
  // Organizar o arbitrar no es jugar: inicio solo anuncia los torneos en los que tiene pareja en pie
  const mias = await ParejaTorneoModel.find({ "jugadores.userId": user._id, estado: "activa" }, { torneoId: 1, categoriaId: 1 }).lean();
  return Promise.all(
    torneos.map(async (t) => {
      const mia = mias.find((p) => igual(p.torneoId, t._id));
      return {
        ...(await resumenDTO(t)),
        apuntado: !!mia,
        eliminado: !!mia && t.estado === "en_curso" && (await eliminada(t, mia)),
      };
    })
  );
};

/** En un torneo en juego, a la pareja ya no le queda nada por jugar y no es porque haya ganado la final */
const eliminada = async (t: TorneoDoc, mia: { _id: unknown; categoriaId: unknown }) => {
  const partidos = (await PartidoTorneoModel.find({ torneoId: t._id, categoriaId: mia.categoriaId })).map((p) => aMotor(p));
  const id = String(mia._id);
  if (!partidos.length || pasosDe(partidos, id).length) return false;
  return !partidos.some((p) => p.ganador === id && esFinal(p, partidos));
};

const RADIO_TIERRA_KM = 6378.1;
const VARIANTES: Record<string, string> = { a: "[aáàä]", e: "[eéèë]", i: "[iíìï]", o: "[oóòö]", u: "[uúùü]", n: "[nñ]" };
/** Lo buscado como expresión que no distingue mayúsculas ni tildes: "penon" encuentra "Peñón" */
const buscable = (texto: string) =>
  new RegExp(
    texto
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/[aeioun]/gi, (letra) => VARIANTES[letra.toLowerCase()]),
    "i"
  );

const publicos = async ({ spotId, lat, lng, radioKm, q }: ListarQuery = {}) => {
  const texto = q && buscable(q);
  const torneos = await TorneoModel.find({
    visibilidad: "publico",
    estado: { $in: ABIERTOS },
    ...(spotId && { spotId }),
    ...(radioKm && {
      location: { $geoWithin: { $centerSphere: [[lng, lat], radioKm / RADIO_TIERRA_KM] } },
    }),
    $and: [
      vivo(),
      ...(texto
        ? [{ $or: ["nombre", "spot.nombre", "spot.ciudad", "lugar.nombre", "lugar.direccion"].map((campo) => ({ [campo]: texto })) }]
        : []),
    ],
  })
    .sort({ fecha: 1 })
    .limit(50);
  return Promise.all(torneos.map(resumenDTO));
};

const editar = async (user: UserDoc, id: string, body: EditarTorneoBody) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    const { numMesas, categoria, password, inscripcion, ...simples } = body;

    exigirModoValido(simples.visibilidad ?? t.visibilidad, inscripcion?.modos ?? modosDe(t));
    if (inscripcion) {
      const ins = t.inscripcion!;
      if (inscripcion.modos.includes("contrasena")) {
        if (inscripcion.password) ins.passwordHash = await bcrypt.hash(inscripcion.password, 10);
        else if (!ins.passwordHash) throw apiError(400, "Indica la contraseña del torneo", "FALTA_CONTRASENA");
      }
      if (inscripcion.modos.includes("qr") && !ins.codigo) ins.codigo = codigoNuevo();
      ins.modos = inscripcion.modos;
    }

    if (password !== undefined) {
      if (!modosDe(t).includes("contrasena")) {
        throw apiError(409, "Este torneo no se apunta con contraseña", "SIN_CONTRASENA");
      }
      t.inscripcion!.passwordHash = await bcrypt.hash(password, 10);
    }

    if (numMesas !== undefined) {
      const enUso = await PartidoTorneoModel.exists({
        torneoId: t._id,
        estado: { $in: ["llamado", "en_juego"] },
        mesa: { $gt: numMesas },
      });
      if (enUso) throw apiError(409, "Hay partidos en las mesas que quieres quitar", "MESA_EN_USO");
      t.set("mesas", mesas(numMesas));
    }
    if (categoria) {
      const cat = categoriaDe(t);
      if (cat.fase !== "inscripcion") {
        throw apiError(409, "El formato no se puede cambiar tras el sorteo", "SORTEO_HECHO");
      }
      const apuntadas = await ParejaTorneoModel.countDocuments({ torneoId: t._id, categoriaId: cat._id, estado: { $ne: "pendiente" } });
      if (categoria.plazas && categoria.plazas < apuntadas) {
        throw apiError(409, `Ya hay ${apuntadas} parejas apuntadas`, "PLAZAS_INSUFICIENTES");
      }
      // El formato se sustituye entero: lo que ya no viene (plazas, grupos, rondas propias) se borra
      cat.set({ ...FORMATO_VACIO, ...categoriaGuardable(categoria) });
    }
    const antes = Object.fromEntries(Object.keys(simples).map((k) => [k, t.get(k)]));
    t.set(simples);
    // La contraseña no se guarda en el historial: solo que se cambió
    await registrar(t, user, "torneo_editado", { antes, despues: { ...simples, numMesas, categoria, ...(inscripcion && { inscripcion: inscripcion.modos }), ...((password || inscripcion?.password) && { password: "cambiada" }) } });
    await llamarMesas(t);
  });
  return detalleDTO(torneo, user);
};

const borrar = async (user: UserDoc, id: string) => {
  const torneo = await TorneoModel.findById(id);
  if (!torneo) throw noEncontrado();
  exigir(torneo, user, ["creador"]);
  // Condicional: si alguien sortea a la vez, el torneo ya no se borra
  const { deletedCount } = await TorneoModel.deleteOne({ _id: id, estado: "inscripcion" });
  if (!deletedCount) {
    throw apiError(409, "Un torneo ya sorteado no se puede borrar", "SORTEO_HECHO");
  }
  await Promise.all([
    ParejaTorneoModel.deleteMany({ torneoId: id }),
    PartidoTorneoModel.deleteMany({ torneoId: id }),
    TorneoEventoModel.deleteMany({ torneoId: id }),
  ]);
  return { id };
};

/* ————— Sorteo y fases ————— */

const barajar = <T>(lista: T[]) => {
  const r = [...lista];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
};

const sortear = async (user: UserDoc, id: string, { categoriaId, ...pedido }: SortearBody = {}) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    const cat = categoriaDe(t, categoriaId);
    if (cat.fase !== "inscripcion") {
      throw apiError(409, "Esta categoría ya está sorteada", "SORTEO_HECHO");
    }
    const parejas = await ParejaTorneoModel.find({
      torneoId: t._id,
      categoriaId: cat._id,
      estado: "activa",
    });
    if (parejas.length < 2) {
      throw apiError(409, "Hacen falta al menos 2 parejas para sortear", "FALTAN_PAREJAS");
    }
    if (cat.formato === "eliminatoria") {
      const cabezas = parejas
        .filter((p) => p.cabezaDeSerie !== null)
        .sort((a, b) => a.cabezaDeSerie! - b.cabezaDeSerie!);
      const resto = barajar(parejas.filter((p) => p.cabezaDeSerie === null));
      const orden = [...cabezas, ...resto].map((p) => String(p._id));
      await mutar(t, cat, () => cuadroDe(cat, orden));
      cat.fase = "cuadro";
    } else {
      // Lo que se diga ahora manda sobre lo previsto al crear: ya se sabe cuántas parejas hay
      const numGrupos = pedido.numGrupos ?? cat.numGrupos;
      const pasan = pedido.pasan ?? (cat.pasanTodas ? "todas" : cat.pasan);
      if (!numGrupos) {
        throw apiError(400, "Indica en cuántos grupos se reparten las parejas", "FALTAN_GRUPOS");
      }
      if (!pasan) {
        throw apiError(400, "Indica cuántas parejas pasan de cada grupo", "FALTA_PASAN");
      }
      const caben = maxGrupos(parejas.length, pasan);
      if (numGrupos > caben) {
        throw apiError(
          400,
          `Con ${parejas.length} parejas caben como mucho ${caben} grupos`,
          "GRUPOS_PEQUENOS"
        );
      }
      cat.numGrupos = numGrupos;
      ponerPasan(cat, pasan);
      const { grupos, partidos } = motor(() =>
        generarGrupos(
          parejas.map((p) => ({ id: String(p._id), cabezaDeSerie: p.cabezaDeSerie ?? undefined })),
          numGrupos
        )
      );
      await mutar(t, cat, () => partidos);
      cat.set("grupos", grupos);
      cat.fase = "grupos";
    }

    // Las solicitudes que nadie aceptó se quedan fuera: tras el sorteo ya no pueden entrar.
    // Se borran aquí, con el sorteo ya hecho: si falla por el camino, siguen donde estaban.
    await ParejaTorneoModel.deleteMany({ torneoId: t._id, categoriaId: cat._id, estado: "pendiente" });

    t.estado = "en_curso";
    t.inscripcionAbierta = t.categorias.some((c) => c.fase === "inscripcion");
    await registrar(t, user, "sorteo", { despues: { categoriaId: String(cat._id) } });
    await llamarMesas(t);
  });
  return detalleDTO(torneo, user);
};

const deshacerSorteo = async (user: UserDoc, id: string, categoriaId?: string) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    const cat = categoriaDe(t, categoriaId);
    const filtro = { torneoId: t._id, categoriaId: cat._id };
    // Las exenciones están finalizadas pero no tienen hora de fin: no cuentan como jugadas
    if (await PartidoTorneoModel.exists({ ...filtro, terminadoEn: { $exists: true } })) {
      throw apiError(409, "Ya se ha jugado algún partido", "TORNEO_EMPEZADO");
    }
    if (cat.fase === "inscripcion") return;
    await PartidoTorneoModel.deleteMany(filtro);
    cat.fase = "inscripcion";
    cat.set("grupos", []);
    if (t.categorias.every((c) => c.fase === "inscripcion")) t.estado = "inscripcion";
    await registrar(t, user, "sorteo_deshecho", { despues: { categoriaId: String(cat._id) } });
  });
  return detalleDTO(torneo, user);
};

/** Terminados los grupos, quien organiza abre el cuadro eliminatorio */
const abrirCuadro = async (user: UserDoc, id: string, categoriaId?: string) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    const cat = categoriaDe(t, categoriaId);
    const docs = await partidosDe(t, cat);
    if (cat.fase !== "grupos" || docs.some((p) => p.estado !== "finalizado")) {
      throw apiError(409, "Aún quedan partidos de grupos por terminar", "GRUPOS_SIN_TERMINAR");
    }
    const retiradas = (
      await ParejaTorneoModel.distinct("_id", { torneoId: t._id, estado: "retirada" })
    ).map(String);
    const partidos = docs.map((d) => aMotor(d));
    const tablas = gruposDe(cat).map((ids, n) =>
      clasificarGrupo(ids, partidos.filter((p) => p.grupo === n))
        .map((f) => f.pareja)
        .filter((pareja) => !retiradas.includes(pareja))
    );
    // Todas, de mejor a peor: primero las que pasan y detrás las que no
    const orden = ordenarClasificados(tablas, Math.max(...tablas.map((g) => g.length)));
    const pasan = cat.pasanTodas ? orden.length : ordenarClasificados(tablas, cat.pasan!).length;
    const cuadro = motor(() =>
      cuadroDe(cat, orden.slice(0, pasan), cat.repesca ? orden.slice(pasan) : [])
    );
    await mutar(t, cat, (ps) => [...ps, ...cuadro]);
    cat.fase = "cuadro";
    await registrar(t, user, "cuadro_abierto", { despues: { categoriaId: String(cat._id) } });
    await trasCambio(t);
  });
  return detalleDTO(torneo, user);
};

/* ————— Parejas ————— */

const exigirInscripcion = async (t: TorneoDoc, cat: Categoria) => {
  if (cat.fase !== "inscripcion") {
    throw apiError(409, "La inscripción está cerrada", "INSCRIPCION_CERRADA");
  }
  // Las solicitudes sin aceptar no ocupan plaza
  const total = await ParejaTorneoModel.countDocuments({ torneoId: t._id, estado: { $ne: "pendiente" } });
  if ((t.tipo === "bar" && total >= TORNEOS.BAR.MAX_PAREJAS) || (cat.plazas && total >= cat.plazas)) {
    throw apiError(409, "El torneo está completo", "TORNEO_LLENO");
  }
};

/** Nadie juega el mismo torneo en dos parejas */
const exigirLibres = async (t: TorneoDoc, userIds: unknown[]) => {
  // Las plazas sin cuenta no tienen a quién repetir (y un `undefined` en el $in casaría con todas ellas)
  const ids = userIds.filter(Boolean);
  if (!ids.length) return;
  const parejas = await ParejaTorneoModel.find({ torneoId: t._id, "jugadores.userId": { $in: ids } }, { jugadores: 1 }).lean();
  // Se dice quién: quien apunta a un equipo no tiene por qué saber dónde más juega su compañero
  const quienes = [...new Set(parejas.flatMap((p) => p.jugadores).filter((j) => ids.some((i) => igual(i, j.userId))).map((j) => j.nombre))];
  if (!quienes.length) return;
  throw apiError(
    409,
    quienes.length > 1 ? `${quienes.join(" y ")} ya están inscritos en este torneo` : `${quienes[0]} ya está inscrito en este torneo`,
    "JUGADOR_YA_INSCRITO"
  );
};

/** Inscribe un equipo en la categoría con una copia de su nombre, color, foto y jugadores */
const inscribirEquipo = async (t: TorneoDoc, cat: Categoria, equipo: EquipoDoc, pendiente = false) => {
  await exigirLibres(t, equipo.jugadores.map((j) => j.userId));
  return ParejaTorneoModel.create({
    torneoId: t._id,
    categoriaId: cat._id,
    equipoId: equipo._id,
    nombre: equipo.nombre,
    color: equipo.color,
    foto: equipo.foto,
    jugadores: equipo.jugadores.map((j) => ({ userId: j.userId, nombre: j.nombre })),
    ...(pendiente && { estado: "pendiente" }),
  });
};

/**
 * Comprueba que quien se apunta trae lo que pide alguna de las formas del torneo.
 * @returns si entra como solicitud pendiente de que la acepten
 */
const exigirEntrada = async (t: TorneoDoc, body: ApuntarseBody) => {
  const modos = modosDe(t);
  const { passwordHash, codigo } = t.inscripcion!;
  if (modos.includes("manual")) {
    throw apiError(403, "En este torneo las parejas las añade quien organiza", "SOLO_ORGANIZADOR");
  }
  const clave = apiError(403, "La contraseña del torneo no es correcta", "CONTRASENA_INCORRECTA");
  const qr = apiError(403, "Escanea el QR del torneo para apuntarte", "CODIGO_INCORRECTO");
  // Lo que se trae equivocado se dice: no se convierte en una solicitud sin avisar
  if (modos.includes("contrasena") && body.password) {
    if (await bcrypt.compare(body.password, passwordHash!)) return false;
    throw clave;
  }
  if (modos.includes("qr") && body.codigo) {
    if (body.codigo === codigo) return false;
    throw qr;
  }
  const abierta = modos.includes("libre");
  if (!abierta && !modos.includes("aprobacion")) throw modos.includes("contrasena") ? clave : qr;
  // Sin clave se apunta o pide plaza quien puede verlo: si no es público, quien trae su enlace
  if (t.visibilidad !== "publico" && body.enlace !== t.tokenSeguimiento) throw noEncontrado();
  return !abierta;
};

const apuntarse = async (user: UserDoc, id: string, body: ApuntarseBody) => {
  let pareja!: ParejaDoc;
  await conBloqueo(id, async (t) => {
    const cat = categoriaDe(t, body.categoriaId);
    if (!t.inscripcionAbierta) {
      throw apiError(409, "La inscripción está cerrada", "INSCRIPCION_CERRADA");
    }
    await exigirInscripcion(t, cat);
    const pide = await exigirEntrada(t, body);

    const equipo = await EquipoModel.findOne({
      _id: body.equipoId,
      estado: EstadoEquipo.ACTIVO,
      "jugadores.userId": user._id,
    });
    if (!equipo) throw apiError(404, "Equipo no encontrado", "EQUIPO_NO_ENCONTRADO");

    pareja = await inscribirEquipo(t, cat, equipo, pide);
    await registrar(t, user, pide ? "pareja_solicitada" : "pareja_inscrita", { parejaId: pareja._id });
    if (pide) await luego(t, () => TorneoNotifier.solicitud(t, pareja));
  });
  return parejaDTO(pareja, false);
};

/** Quien organiza acepta una solicitud de plaza; rechazarla es borrar la pareja */
const aceptarPareja = async (user: UserDoc, id: string, parejaId: string) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    const pareja = await ParejaTorneoModel.findOne({ _id: parejaId, torneoId: t._id });
    if (!pareja) throw apiError(404, "Pareja no encontrada", "PAREJA_NO_ENCONTRADA");
    if (pareja.estado !== "pendiente") return;
    await exigirInscripcion(t, categoriaDe(t, String(pareja.categoriaId)));
    pareja.estado = "activa";
    await pareja.save();
    await registrar(t, user, "pareja_aceptada", { parejaId });
    await luego(t, () => TorneoNotifier.aceptada(t, pareja));
  });
  return detalleDTO(torneo, user);
};

/** Otro código para el QR de inscripción: el anterior deja de valer */
const regenerarCodigo = async (user: UserDoc, id: string) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    if (!modosDe(t).includes("qr")) {
      throw apiError(409, "Este torneo no se apunta con QR", "SIN_QR");
    }
    t.inscripcion!.codigo = codigoNuevo();
    await registrar(t, user, "codigo_regenerado");
  });
  return detalleDTO(torneo, user);
};

/** Quien organiza añade un equipo que ya existe, sea cual sea el modo de inscripción */
const altaEquipo = async (user: UserDoc, id: string, body: ParejaEquipoBody) => {
  let pareja!: ParejaDoc;
  await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    const cat = categoriaDe(t, body.categoriaId);
    await exigirInscripcion(t, cat);
    const equipo = await EquipoModel.findOne({ _id: body.equipoId, estado: EstadoEquipo.ACTIVO });
    if (!equipo) throw apiError(404, "Equipo no encontrado", "EQUIPO_NO_ENCONTRADO");
    pareja = await inscribirEquipo(t, cat, equipo);
    await registrar(t, user, "pareja_inscrita", { parejaId: pareja._id });
  });
  return parejaDTO(pareja, true);
};

const altaManual = async (user: UserDoc, id: string, body: ParejaManualBody) => {
  let pareja!: ParejaDoc;
  await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    const cat = categoriaDe(t, body.categoriaId);
    await exigirInscripcion(t, cat);

    // Los jugadores con cuenta quedan enlazados: verán el torneo como suyo
    const ids = body.jugadores.flatMap((j) => (typeof j === "string" ? [] : [j.userId]));
    if (new Set(ids).size !== ids.length) {
      throw apiError(400, "Los dos jugadores son la misma cuenta", "JUGADOR_REPETIDO");
    }
    const cuentas = await UserModel.find({ _id: { $in: ids }, suspendido: { $ne: true } }, { name: 1 }).lean();
    if (cuentas.length !== ids.length) {
      throw apiError(404, "No existe ningún jugador con esa cuenta", "JUGADOR_NO_ENCONTRADO");
    }
    await exigirLibres(t, ids);

    pareja = await ParejaTorneoModel.create({
      torneoId: t._id,
      categoriaId: cat._id,
      nombre: body.nombre,
      jugadores: body.jugadores.map((j) =>
        typeof j === "string"
          ? { nombre: j }
          : { userId: j.userId, nombre: cuentas.find((c) => String(c._id) === j.userId)!.name! }
      ),
    });
    await registrar(t, user, "pareja_inscrita", { parejaId: pareja._id });
  });
  return parejaDTO(pareja, true);
};

const editarPareja = async (
  user: UserDoc,
  id: string,
  parejaId: string,
  body: EditarParejaBody
) => {
  let pareja!: ParejaDoc;
  await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    const encontrada = await ParejaTorneoModel.findOne({ _id: parejaId, torneoId: t._id });
    if (!encontrada) throw apiError(404, "Pareja no encontrada", "PAREJA_NO_ENCONTRADA");
    pareja = encontrada;
    const antes = { cabezaDeSerie: pareja.cabezaDeSerie, pagado: pareja.pagado };
    pareja.set(body);
    await pareja.save();
    await registrar(t, user, "pareja_editada", { parejaId: pareja._id, antes, despues: body });
  });
  return parejaDTO(pareja, true);
};

/**
 * Fija de una vez todas las cabezas de serie de una categoría, en orden. Se manda
 * la lista entera para que reordenar no deje números repetidos a medio camino.
 */
const ponerCabezas = async (user: UserDoc, id: string, { parejaIds, categoriaId }: CabezasBody) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    const cat = categoriaDe(t, categoriaId);
    if (cat.fase !== "inscripcion") {
      throw apiError(409, "Esta categoría ya está sorteada", "SORTEO_HECHO");
    }
    const filtro = { torneoId: t._id, categoriaId: cat._id };
    const validas = await ParejaTorneoModel.countDocuments({ ...filtro, _id: { $in: parejaIds } });
    if (validas !== parejaIds.length) {
      throw apiError(404, "Pareja no encontrada", "PAREJA_NO_ENCONTRADA");
    }
    await ParejaTorneoModel.bulkWrite([
      { updateMany: { filter: filtro, update: { $set: { cabezaDeSerie: null } } } },
      ...parejaIds.map((parejaId, i) => ({
        updateOne: { filter: { _id: parejaId }, update: { $set: { cabezaDeSerie: i + 1 } } },
      })),
    ]);
    await registrar(t, user, "cabezas_de_serie", { despues: { parejaIds } });
  });
  return detalleDTO(torneo, user);
};

/** Antes del sorteo la pareja se borra; después se retira y pierde lo pendiente. No mira permisos. */
const sacarPareja = async (t: TorneoDoc, pareja: ParejaDoc, actor: UserDoc | null) => {
  const cat = categoriaDe(t, String(pareja.categoriaId));
  const parejaId = String(pareja._id);
  if (cat.fase === "inscripcion") {
    await pareja.deleteOne();
    await registrar(t, actor, "pareja_borrada", { parejaId, antes: { nombre: pareja.nombre } });
    return;
  }
  if (pareja.estado === "retirada") return;
  await mutar(t, cat, (ps) => retirarPareja(ps, parejaId, Date.now()));
  pareja.estado = "retirada";
  await pareja.save();
  await registrar(t, actor, "pareja_retirada", { parejaId });
  await trasCambio(t);
};

const quitarPareja = async (user: UserDoc, id: string, parejaId: string) => {
  const torneo = await conBloqueo(id, async (t) => {
    const pareja = await ParejaTorneoModel.findOne({ _id: parejaId, torneoId: t._id });
    if (!pareja) throw apiError(404, "Pareja no encontrada", "PAREJA_NO_ENCONTRADA");
    const esSuya = pareja.jugadores.some((j) => igual(j.userId, user._id));
    // Antes del sorteo cada cual puede borrar la suya; después solo retira quien organiza
    if (!esSuya || categoriaDe(t, String(pareja.categoriaId)).fase !== "inscripcion") exigir(t, user, ORGANIZA);
    await sacarPareja(t, pareja, user);
  });
  return detalleDTO(torneo, user);
};

/**
 * Una cuenta deja de poder participar (eliminada o suspendida): sus torneos sin terminar se
 * cancelan, deja de colaborar en los ajenos y sus parejas salen de los que aún se juegan.
 * Con `borrada`, además su nombre desaparece de los torneos que quedan como historial.
 */
const retirarCuenta = async (userId: unknown, { borrada = false } = {}) => {
  const suyos = await TorneoModel.distinct("_id", { creadorId: userId, estado: { $in: ABIERTOS } });
  for (const id of suyos) {
    await conBloqueo(String(id), async (t) => {
      t.set({ estado: "cancelado", inscripcionAbierta: false });
      await registrar(t, null, "torneo_cancelado");
    });
  }
  await TorneoModel.updateMany({ "colaboradores.userId": userId }, { $pull: { colaboradores: { userId } } });

  const parejas = await ParejaTorneoModel.find({ "jugadores.userId": userId, estado: { $ne: "retirada" } });
  const vivos = (
    await TorneoModel.distinct("_id", { _id: { $in: parejas.map((p) => p.torneoId) }, estado: { $in: ABIERTOS } })
  ).map(String);
  for (const pareja of parejas.filter((p) => vivos.includes(String(p.torneoId)))) {
    await conBloqueo(String(pareja.torneoId), async (t) => {
      // En una categoría ya terminada su puesto se queda como está
      if (categoriaDe(t, String(pareja.categoriaId)).fase !== "finalizada") await sacarPareja(t, pareja, null);
    });
  }

  if (borrada) {
    await ParejaTorneoModel.updateMany(
      { "jugadores.userId": userId },
      { $set: { "jugadores.$[j].nombre": "Cuenta eliminada" }, $unset: { "jugadores.$[j].userId": 1 } },
      { arrayFilters: [{ "j.userId": userId }] }
    );
  }
};

/* ————— Partidos ————— */

const partidoDe = async (t: TorneoDoc, partidoId: string) => {
  const partido = await PartidoTorneoModel.findOne({ _id: partidoId, torneoId: t._id });
  if (!partido) throw apiError(404, "Partido no encontrado", "PARTIDO_NO_ENCONTRADO");
  const cat = categoriaDe(t, String(partido.categoriaId));
  const formato = formatoDePartido(aMotor(partido), await partidosDe(t, cat), formatosDe(cat));
  return { partido, cat, formato };
};

/** La pareja con la que `user` juega este partido, si juega */
const miParejaEn = (partido: PartidoDoc, user: UserDoc) =>
  ParejaTorneoModel.findOne({
    _id: { $in: [partido.parejaA, partido.parejaB] },
    "jugadores.userId": user._id,
  });

/** Da un resultado por definitivo: avanza al ganador y limpia la confirmación pendiente */
const cerrarPartido = async (
  t: TorneoDoc,
  cat: Categoria,
  partido: PartidoDoc,
  juegos: Juego[],
  formato: Formato
) => {
  await mutar(t, cat, (ps) => aplicarResultado(ps, partido.clave, juegos, formato, Date.now()));
  await PartidoTorneoModel.updateOne(
    { _id: partido._id },
    { $unset: { enviadoPor: 1, confirmarAntesDe: 1 } }
  );
  await trasCambio(t);
};

const enviarResultado = async (
  user: UserDoc,
  id: string,
  partidoId: string,
  juegos: Juego[]
) => {
  const torneo = await conBloqueo(id, async (t) => {
    const { partido, cat, formato } = await partidoDe(t, partidoId);
    const rol = rolDe(t, user);

    // Quien organiza o arbitra: el resultado vale al momento, también para corregir
    if (rol && ARBITRA.includes(rol)) {
      const corrige = partido.estado === "finalizado";
      // El cuadro se montó con la clasificación de los grupos: cambiarla después lo dejaría contradiciéndola
      if (corrige && partido.fase === "grupos" && cat.fase !== "grupos") {
        throw apiError(409, "El cuadro ya está abierto: los resultados de grupos no se pueden cambiar", "GRUPOS_CERRADOS");
      }
      const antes = { juegos: aMotor(partido).juegos, ganador: str(partido.ganador) };
      await cerrarPartido(t, cat, partido, juegos, formato);
      await registrar(t, user, corrige ? "resultado_corregido" : "resultado_introducido", {
        partidoId,
        antes,
        despues: { juegos },
      });
      return;
    }

    const miPareja = await miParejaEn(partido, user);
    if (!miPareja) {
      throw apiError(403, "No juegas este partido", "PARTIDO_AJENO");
    }
    if (!["pendiente", "llamado", "en_juego"].includes(partido.estado) || !partido.parejaA || !partido.parejaB) {
      throw apiError(409, "Este partido no admite resultado ahora", "PARTIDO_NO_JUGABLE");
    }
    motor(() => validarJuegos(juegos, formato));

    partido.set({
      estado: "enviado",
      juegos,
      enviadoPor: miPareja._id,
      confirmarAntesDe: new Date(Date.now() + TORNEOS.PLAZO_CONFIRMACION_MIN * 60_000),
    });
    await partido.save();
    await registrar(t, user, "resultado_enviado", { partidoId, despues: { juegos } });
    // La mesa queda libre en cuanto se envía el resultado
    await llamarMesas(t);
    await luego(t, () => TorneoNotifier.confirmar(t, partido, miPareja));
  });
  return detalleDTO(torneo, user);
};

/** La pareja rival confirma (`acepta`) o rechaza el resultado enviado */
const responderResultado = async (
  user: UserDoc,
  id: string,
  partidoId: string,
  acepta: boolean
) => {
  const torneo = await conBloqueo(id, async (t) => {
    const { partido, cat, formato } = await partidoDe(t, partidoId);
    if (partido.estado !== "enviado") {
      throw apiError(409, "No hay ningún resultado pendiente de confirmar", "SIN_RESULTADO_ENVIADO");
    }
    const miPareja = await miParejaEn(partido, user);
    if (!miPareja || igual(miPareja._id, partido.enviadoPor)) {
      throw apiError(403, "El resultado lo confirma la pareja rival", "CONFIRMA_EL_RIVAL");
    }

    if (acepta) {
      await cerrarPartido(t, cat, partido, aMotor(partido).juegos, formato);
      await registrar(t, user, "resultado_confirmado", { partidoId });
    } else {
      partido.estado = "disputa";
      await partido.save();
      await registrar(t, user, "resultado_rechazado", { partidoId });
      await luego(t, () => TorneoNotifier.rechazado(t, partido, miPareja));
    }
  });
  return detalleDTO(torneo, user);
};

const marcarNoPresentado = async (
  user: UserDoc,
  id: string,
  partidoId: string,
  parejaId: string
) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ARBITRA);
    const { partido, cat } = await partidoDe(t, partidoId);
    if (partido.estado === "finalizado") {
      throw apiError(409, "El partido ya ha terminado", "PARTIDO_NO_JUGABLE");
    }
    await mutar(t, cat, (ps) => noPresentado(ps, partido.clave, parejaId, Date.now()));
    await registrar(t, user, "no_presentado", { partidoId, parejaId });
    await trasCambio(t);
  });
  return detalleDTO(torneo, user);
};

const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** Sube o cambia el cartel del torneo (su foto de portada); vale en cualquier momento */
const cambiarCartel = async (user: UserDoc, id: string, file?: Express.Multer.File) => {
  if (!file?.buffer) throw apiError(400, "No se recibió ninguna imagen", "FOTO_AUSENTE");
  // El permiso se mira antes de subir nada, y otra vez con el torneo reservado
  const previo = await TorneoModel.findById(id);
  if (!previo) throw noEncontrado();
  exigir(previo, user, ORGANIZA);
  // Subir la imagen puede tardar: se hace sin reservar el torneo, que solo se toca para apuntar la ruta
  const ruta = `torneos/${id}/${uuidv4()}.${EXTENSION[file.mimetype] ?? "jpg"}`;
  await bucket.file(ruta).save(file.buffer, { contentType: file.mimetype, resumable: false, public: false }).catch(falloAlmacenamiento);

  let anterior = previo.cartel;
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    anterior = t.cartel;
    t.cartel = ruta;
  });
  if (anterior) {
    // El cartel viejo ya no se usa: si no se puede borrar, solo queda huérfano
    await bucket
      .file(anterior)
      .delete({ ignoreNotFound: true })
      .catch((err) => console.error("Error al borrar el cartel anterior del torneo:", err));
  }
  return detalleDTO(torneo, user);
};

/** Pone un partido en una mesa concreta, o lo devuelve a la cola con `mesa: null` */
const moverMesa = async (user: UserDoc, id: string, partidoId: string, mesa: number | null) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ORGANIZA);
    const { partido } = await partidoDe(t, partidoId);
    const antes = { mesa: partido.mesa, estado: partido.estado };

    if (mesa === null) {
      if (partido.estado !== "llamado") {
        throw apiError(409, "Solo vuelve a la cola un partido llamado y sin empezar", "PARTIDO_NO_JUGABLE");
      }
      partido.set({ estado: "pendiente", mesa: null });
    } else {
      if (!["pendiente", "llamado"].includes(partido.estado) || !partido.parejaA || !partido.parejaB) {
        throw apiError(409, "Este partido no se puede llamar ahora", "PARTIDO_NO_JUGABLE");
      }
      if (!t.mesas.some((m) => m.numero === mesa)) {
        throw apiError(404, "Esa mesa no existe en el torneo", "MESA_NO_ENCONTRADA");
      }
      const ocupada = await PartidoTorneoModel.exists({
        torneoId: t._id,
        _id: { $ne: partido._id },
        estado: { $in: ["llamado", "en_juego"] },
        mesa,
      });
      if (ocupada) throw apiError(409, "Esa mesa está ocupada", "MESA_EN_USO");
      partido.set({ estado: "llamado", mesa, llamadoEn: new Date() });
    }
    await partido.save();
    await registrar(t, user, "mesa_cambiada", { partidoId, antes, despues: { mesa } });
    // Llamado a mano: las mesas automáticas no lo ven como nuevo y no avisarían
    if (mesa !== null) await luego(t, () => TorneoNotifier.teToca(t, [partidoId]));
    // Devuelto a la cola: su mesa es para otro partido; sin esto se le volvería a llamar al momento
    await llamarMesas(t, mesa === null ? partidoId : undefined);
  });
  return detalleDTO(torneo, user);
};

/**
 * Quien lleva el torneo confirma que un partido llamado ya se está jugando: así la mesa
 * de control solo avisa de las llamadas a las que nadie ha acudido.
 */
const empezarPartido = async (user: UserDoc, id: string, partidoId: string) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ARBITRA);
    const { partido } = await partidoDe(t, partidoId);
    if (partido.estado !== "llamado") {
      throw apiError(409, "Solo empieza un partido que está llamado a una mesa", "PARTIDO_NO_JUGABLE");
    }
    partido.set({ estado: "en_juego" });
    await partido.save();
    await registrar(t, user, "partido_empezado", { partidoId });
  });
  return detalleDTO(torneo, user);
};

/** Da por buenos los resultados enviados cuyo plazo de confirmación ha vencido */
const confirmarVencidos = async (now = new Date()) => {
  const vencidos = await PartidoTorneoModel.find(
    { estado: "enviado", confirmarAntesDe: { $lte: now } },
    { torneoId: 1 }
  ).limit(200);

  let confirmados = 0;
  for (const { _id, torneoId } of vencidos) {
    await conBloqueo(String(torneoId), async (t) => {
      const { partido, cat, formato } = await partidoDe(t, String(_id));
      // Pudo confirmarse o rechazarse mientras esperábamos el turno
      if (partido.estado !== "enviado") return;
      await cerrarPartido(t, cat, partido, aMotor(partido).juegos, formato);
      await registrar(t, null, "resultado_confirmado_plazo", { partidoId: _id });
      confirmados++;
    });
  }
  return { confirmados };
};

/* ————— Colaboradores e historial ————— */

const agregarColaborador = async (
  user: UserDoc,
  id: string,
  { username, rol }: { username: string; rol: "organizador" | "arbitro" }
) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ["creador"]);
    const otro = await UserModel.findOne({ name: username })
      .collation(USERNAME_COLLATION)
      .lean<UserDoc | null>();
    if (!otro) throw apiError(404, "No existe ningún jugador con ese nombre", "JUGADOR_NO_ENCONTRADO");
    if (igual(otro._id, t.creadorId)) {
      throw apiError(400, "Quien crea el torneo ya lo gestiona", "YA_ES_CREADOR");
    }

    const actual = t.colaboradores.find((c) => igual(c.userId, otro._id));
    if (actual) {
      actual.rol = rol;
    } else {
      if (t.tipo === "bar" && t.colaboradores.length >= TORNEOS.BAR.MAX_COLABORADORES) {
        throw apiError(
          409,
          `Un torneo de bar admite ${TORNEOS.BAR.MAX_COLABORADORES} colaborador`,
          "TORNEO_BAR_LIMITE"
        );
      }
      t.colaboradores.push({ userId: otro._id, rol });
    }
    await registrar(t, user, "colaborador_agregado", { despues: { userId: String(otro._id), rol } });
  });
  return detalleDTO(torneo, user);
};

const quitarColaborador = async (user: UserDoc, id: string, userId: string) => {
  const torneo = await conBloqueo(id, async (t) => {
    exigir(t, user, ["creador"]);
    t.set("colaboradores", t.colaboradores.filter((c) => !igual(c.userId, userId)));
    await registrar(t, user, "colaborador_quitado", { antes: { userId } });
  });
  return detalleDTO(torneo, user);
};

/* —— Plazas sin cuenta —— */

/** Sin 0, O, 1, I ni L: el código se dicta y se teclea en un bar */
const LETRAS_CODIGO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const nuevoCodigo = () => Array.from({ length: 8 }, () => LETRAS_CODIGO[randomInt(LETRAS_CODIGO.length)]).join("");

/** La pareja y su plaza `n`, que quien organiza puede tocar: las de un equipo inscrito son del equipo */
const plazaDe = async (t: TorneoDoc, user: UserDoc, parejaId: string, n: number) => {
  exigir(t, user, ORGANIZA);
  const pareja = await ParejaTorneoModel.findOne({ _id: parejaId, torneoId: t._id });
  if (!pareja || !pareja.jugadores[n]) throw apiError(404, "Pareja no encontrada", "PAREJA_NO_ENCONTRADA");
  if (pareja.equipoId) {
    throw apiError(409, "Esta pareja es un equipo: sus jugadores son los del equipo", "PLAZA_DE_EQUIPO");
  }
  return { pareja, jugador: pareja.jugadores[n] };
};
const exigirSinCuenta = (jugador: { userId?: unknown }) => {
  if (jugador.userId) throw apiError(409, "Esta plaza ya tiene una cuenta", "PLAZA_CON_CUENTA");
};
const codigoNoValido = () => apiError(404, "Ese código no vale o ya se ha usado", "CODIGO_NO_VALIDO");
const parejaDelCodigo = async (torneoId: unknown, codigo: string) => {
  const pareja = codigo && (await ParejaTorneoModel.findOne({ torneoId, "jugadores.codigoPlaza": codigo }));
  if (!pareja) throw codigoNoValido();
  const n = pareja.jugadores.findIndex((j) => j.codigoPlaza === codigo);
  return { pareja, n, jugador: pareja.jugadores[n], companero: pareja.jugadores[1 - n] };
};

/** El código de la plaza (para el QR, el enlace o dictarlo). Es siempre el mismo hasta que se usa. */
const codigoPlaza = async (user: UserDoc, id: string, parejaId: string, n: number) => {
  let codigo!: string;
  await conBloqueo(id, async (t) => {
    const { pareja, jugador } = await plazaDe(t, user, parejaId, n);
    exigirSinCuenta(jugador);
    jugador.codigoPlaza ??= nuevoCodigo();
    codigo = jugador.codigoPlaza;
    await pareja.save();
  });
  return { codigo };
};

/** Quien organiza enlaza la plaza a una cuenta, igual que al dar de alta una pareja con cuentas */
const asignarPlaza = async (user: UserDoc, id: string, parejaId: string, n: number, username: string) => {
  const torneo = await conBloqueo(id, async (t) => {
    const { pareja, jugador } = await plazaDe(t, user, parejaId, n);
    exigirSinCuenta(jugador);
    const otro = await UserModel.findOne({ name: username, suspendido: { $ne: true } })
      .collation(USERNAME_COLLATION)
      .lean<UserDoc | null>();
    if (!otro) throw apiError(404, "No existe ningún jugador con ese nombre", "JUGADOR_NO_ENCONTRADO");
    await exigirLibres(t, [otro._id]);
    const antes = { nombre: jugador.nombre };
    pareja.jugadores[n] = { userId: otro._id, nombre: otro.name! } as never;
    await pareja.save();
    await registrar(t, user, "plaza_asignada", { parejaId, antes, despues: { userId: String(otro._id), nombre: otro.name } });
  });
  return detalleDTO(torneo, user);
};

/** Deshace un enlace equivocado: la plaza conserva el nombre y vuelve a estar sin cuenta */
const liberarPlaza = async (user: UserDoc, id: string, parejaId: string, n: number) => {
  const torneo = await conBloqueo(id, async (t) => {
    const { pareja, jugador } = await plazaDe(t, user, parejaId, n);
    if (!jugador.userId) return;
    const antes = { userId: String(jugador.userId), nombre: jugador.nombre };
    pareja.jugadores[n] = { nombre: jugador.nombre } as never;
    await pareja.save();
    await registrar(t, user, "plaza_liberada", { parejaId, antes });
  });
  return detalleDTO(torneo, user);
};

/** De quién es la plaza de un código, para confirmarlo antes de quedársela */
const verPlaza = async (id: string, codigo: string) => {
  const { pareja, jugador, companero } = await parejaDelCodigo(id, codigo);
  return { parejaId: String(pareja._id), pareja: pareja.nombre, jugador: jugador.nombre, companero: companero?.nombre ?? null };
};

/** La cuenta se queda la plaza: el torneo y sus partidos pasan a ser suyos */
const reclamarPlaza = async (user: UserDoc, id: string, codigo: string) => {
  const torneo = await conBloqueo(id, async (t) => {
    const { pareja, n, jugador } = await parejaDelCodigo(t._id, codigo);
    await exigirLibres(t, [user._id]);
    const antes = { nombre: jugador.nombre };
    pareja.jugadores[n] = { userId: user._id, nombre: user.name! } as never;
    await pareja.save();
    await registrar(t, user, "plaza_reclamada", { parejaId: pareja._id, antes, despues: { userId: String(user._id), nombre: user.name } });
  });
  return detalleDTO(torneo, user);
};

/**
 * El compañero sin cuenta de un equipo ya tiene cuenta: ocupa su plaza en los torneos del equipo, jugados o por jugar,
 * para que cuenten en su historial. Donde ya juega con otra pareja, la plaza se queda como estaba.
 */
const cuentaEnEquipo = async (equipoId: unknown, user: UserDoc) => {
  const yaJuega = await ParejaTorneoModel.distinct("torneoId", { "jugadores.userId": user._id });
  const parejas = await ParejaTorneoModel.find({ equipoId, torneoId: { $nin: yaJuega } }, { torneoId: 1 }).lean();
  for (const { _id, torneoId } of parejas) {
    await conBloqueo(String(torneoId), async (t) => {
      const pareja = await ParejaTorneoModel.findById(_id);
      const n = pareja?.jugadores.findIndex((j) => !j.userId) ?? -1;
      if (!pareja || n < 0 || (await ParejaTorneoModel.exists({ torneoId: t._id, "jugadores.userId": user._id }))) return;
      const antes = { nombre: pareja.jugadores[n].nombre };
      pareja.jugadores[n] = { userId: user._id, nombre: user.name! } as never;
      await pareja.save();
      await registrar(t, user, "plaza_reclamada", { parejaId: pareja._id, antes, despues: { userId: String(user._id), nombre: user.name } });
    }).catch((err) => console.error("Error al enlazar la cuenta en un torneo del equipo:", err));
  }
};

const historial = async (user: UserDoc, id: string) => {
  const torneo = await TorneoModel.findById(id);
  if (!torneo) throw noEncontrado();
  exigir(torneo, user, ORGANIZA);

  const eventos = await TorneoEventoModel.find({ torneoId: id })
    .sort({ createdAt: -1, _id: -1 })
    .limit(500)
    .lean();
  const actores = await UserModel.find(
    { _id: { $in: eventos.map((e) => e.actorId).filter(Boolean) } },
    { name: 1 }
  ).lean();

  return eventos.map((e) => {
    const actor = actores.find((a) => igual(a._id, e.actorId));
    return {
      id: String(e._id),
      tipo: e.tipo,
      fecha: e.createdAt,
      actor: e.actorId ? { id: String(e.actorId), nombre: actor?.name ?? null } : null,
      partidoId: str(e.partidoId),
      parejaId: str(e.parejaId),
      antes: e.antes ?? null,
      despues: e.despues ?? null,
    };
  });
};

export const TorneoService = {
  cuentaEnEquipo,
  codigoPlaza,
  asignarPlaza,
  liberarPlaza,
  verPlaza,
  reclamarPlaza,
  trayectoria,
  cambiarCartel,
  avisos,
  crear,
  ver,
  version,
  permisos,
  mios,
  publicos,
  editar,
  borrar,
  sortear,
  deshacerSorteo,
  abrirCuadro,
  ponerCabezas,
  apuntarse,
  regenerarCodigo,
  aceptarPareja,
  altaEquipo,
  altaManual,
  editarPareja,
  quitarPareja,
  retirarCuenta,
  enviarResultado,
  responderResultado,
  marcarNoPresentado,
  moverMesa,
  empezarPartido,
  confirmarVencidos,
  agregarColaborador,
  quitarColaborador,
  historial,
};
