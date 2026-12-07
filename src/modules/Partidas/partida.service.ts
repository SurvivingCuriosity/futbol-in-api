import { PARTIDAS } from "@/config/partidas";
import { getAvatarUrl } from "@/infra/gcp_storage.service";
import { FutbolinModel } from "@/modules/Futbolines/futbolin.model";
import { BloqueoService } from "@/modules/Moderacion/bloqueo.service";
import { PartidaNotifier } from "@/modules/Notificaciones/partida.notifier";
import { UserDoc, UserModel } from "@/modules/User/user.model";
import { ApiError, apiError } from "@/utils/ApiError";
import { isElevatedRole } from "@/utils/authz";
import {
  EstadoPartidaGuardado,
  NivelPartida,
  Posicion,
  RolParticipante,
  TipoFutbolin,
  TipoInicioPartida,
} from "futbol-in-core/enum";
import { getEstadoPartida, puedeApuntarse } from "futbol-in-core/helpers";
import {
  CrearPartidaBody,
  FeedPartidasQuery,
  MENSAJE_PARTIDA_MAX,
  NOTA_PARTIDA_MAX,
  PLAZAS_MAX,
  PLAZAS_MIN,
  PROGRAMADA_MAX_DIAS,
  PROGRAMADA_MIN_MINUTOS,
  RADIO_ZONA_DEFAULT_KM,
  RADIOS_ZONA_KM,
} from "futbol-in-core/schemas";
import {
  ParticipanteDTO,
  PartidaDTO,
  PartidasConfigDTO,
} from "futbol-in-core/types";
import { FilterQuery, Types } from "mongoose";
import { FanoutEstado, PartidaDoc, PartidaModel } from "./partida.model";

const MIN = 60 * 1000;
const RADIO_TIERRA_KM = 6378.1;
const FEED_LIMIT = 50;
const HISTORIAL_LIMIT = 30;
/** Antelación mínima con la que debe crearse una partida para que tenga recordatorio */
const REMINDER_MIN_LEAD_MIN = 60;
/** Margen para diferencias de reloj entre el móvil y el servidor */
const TOLERANCIA_RELOJ_MS = 2 * MIN;

const oid = (id: string | Types.ObjectId) => new Types.ObjectId(String(id));

const notFound = () =>
  apiError(404, "No se encontró la partida", "PARTIDA_NO_ENCONTRADA");

/* ───────────────────────── Tiempos ───────────────────────── */

/** Inicio, cierre de inscripción y fin, siempre con el reloj del servidor */
const computeTimes = (cuando: CrearPartidaBody["cuando"], now: Date) => {
  let inicio: Date;
  let cierreMin: number;

  if (cuando.tipo === TipoInicioPartida.PROGRAMADA) {
    inicio = new Date(cuando.inicio);
    const minimo = now.getTime() + PROGRAMADA_MIN_MINUTOS * MIN - TOLERANCIA_RELOJ_MS;
    const maximo = now.getTime() + PROGRAMADA_MAX_DIAS * 24 * 60 * MIN;
    if (inicio.getTime() < minimo) {
      throw apiError(
        400,
        `Una partida programada debe empezar dentro de al menos ${PROGRAMADA_MIN_MINUTOS} minutos. Para antes, usa "Ahora" o "En 30 min".`,
        "INICIO_DEMASIADO_PRONTO"
      );
    }
    if (inicio.getTime() > maximo) {
      throw apiError(
        400,
        `Solo se pueden programar partidas con ${PROGRAMADA_MAX_DIAS} días de antelación como máximo`,
        "INICIO_DEMASIADO_TARDE"
      );
    }
    cierreMin = PARTIDAS.JOIN_WINDOW_SCHEDULED_MIN;
  } else {
    const espera = cuando.tipo === TipoInicioPartida.EN_30 ? 30 : 0;
    inicio = new Date(now.getTime() + espera * MIN);
    cierreMin = PARTIDAS.JOIN_WINDOW_IMMEDIATE_MIN;
  }

  return {
    inicio,
    cierreAt: new Date(inicio.getTime() + cierreMin * MIN),
    finAt: new Date(inicio.getTime() + PARTIDAS.DURATION_MIN * MIN),
  };
};

/* ───────────────────────── DTO ───────────────────────── */

type BasicUser = {
  _id: Types.ObjectId;
  name?: string | null;
  imagen?: string | null;
  posicion?: string | null;
};

const loadUsers = async (partidas: PartidaDoc[]) => {
  const ids = new Set<string>();
  for (const p of partidas) {
    for (const part of p.participantes) ids.add(String(part.userId));
  }
  const users = await UserModel.find(
    { _id: { $in: [...ids] } },
    { name: 1, imagen: 1, posicion: 1 }
  ).lean<BasicUser[]>();
  return new Map(users.map((u) => [String(u._id), u]));
};

const toDTO = async (
  p: PartidaDoc,
  viewerId: string,
  usuarios: Map<string, BasicUser>,
  now: Date
): Promise<PartidaDTO> => {
  const participantes: ParticipanteDTO[] = await Promise.all(
    p.participantes.map(async (part) => {
      const u = usuarios.get(String(part.userId));
      return {
        id: String(part.userId),
        // Una cuenta eliminada sigue ocupando su sitio hasta que acaba la partida
        name: u?.name ?? "Usuario eliminado",
        imagen: await getAvatarUrl(u?.imagen),
        posicion: (u?.posicion as Posicion) || null,
        rol: part.rol as RolParticipante,
        joinedAt: part.joinedAt.toISOString(),
      };
    })
  );

  const estadoGuardado = p.estado as EstadoPartidaGuardado;
  const base = {
    estadoGuardado,
    inicio: p.inicio,
    cierreAt: p.cierreAt,
    finAt: p.finAt,
    numParticipantes: p.numParticipantes,
    plazasMax: p.plazasMax,
  };
  const esParticipante = p.participantes.some(
    (part) => String(part.userId) === viewerId
  );
  const expulsado = p.expulsados.some((id) => String(id) === viewerId);
  const [lng, lat] = p.location!.coordinates;

  return {
    id: String(p._id),
    spot: {
      id: String(p.spotId),
      nombre: p.spot!.nombre,
      ciudad: p.spot!.ciudad,
      tipoFutbolin: p.spot!.tipoFutbolin as TipoFutbolin,
      googlePlaceId: p.spot!.googlePlaceId,
      coords: { lat, lng },
    },
    creadorId: String(p.creadorId),
    tipoInicio: p.tipoInicio as TipoInicioPartida,
    inicio: p.inicio.toISOString(),
    cierreAt: p.cierreAt.toISOString(),
    finAt: p.finAt.toISOString(),
    estadoGuardado,
    estado: getEstadoPartida(base, now),
    plazasBuscadas: p.plazasBuscadas ?? null,
    plazasMax: p.plazasMax,
    numParticipantes: p.numParticipantes,
    participantes,
    nota: p.nota || null,
    nivel: (p.nivel as NivelPartida) || null,
    posicionBuscada: (p.posicionBuscada as Posicion) || null,
    numMensajes: p.numMensajes,
    createdAt: p.createdAt.toISOString(),
    viewer: {
      esCreador: String(p.creadorId) === viewerId,
      esParticipante,
      puedeApuntarse:
        !esParticipante && !expulsado && !p.oculta && puedeApuntarse(base, now),
    },
  };
};

const toDTOs = async (partidas: PartidaDoc[], viewerId: string, now: Date) => {
  const usuarios = await loadUsers(partidas);
  return Promise.all(partidas.map((p) => toDTO(p, viewerId, usuarios, now)));
};

const toSingleDTO = async (p: PartidaDoc, viewerId: string, now: Date) =>
  (await toDTOs([p], viewerId, now))[0];

/* ───────────────────────── Consultas ───────────────────────── */

/** Partidas que siguen vivas: no canceladas ni finalizadas, y sin pasar su hora de fin */
const activeFilter = (now: Date): FilterQuery<PartidaDoc> => ({
  estado: EstadoPartidaGuardado.ACTIVA,
  finAt: { $gt: now },
});

const withinRadius = (lat: number, lng: number, radioKm: number) => ({
  $geoWithin: { $centerSphere: [[lng, lat], radioKm / RADIO_TIERRA_KM] },
});

const feed = async (
  user: UserDoc,
  query: FeedPartidasQuery,
  now = new Date()
): Promise<PartidaDTO[]> => {
  const uid = String(user._id);

  if (query.ambito === "mias") {
    const mias: FilterQuery<PartidaDoc> = { "participantes.userId": user._id };

    if (query.estado === "activas") {
      const docs = await PartidaModel.find({ ...mias, ...activeFilter(now) })
        .sort({ inicio: 1 })
        .limit(FEED_LIMIT)
        .lean<PartidaDoc[]>();
      return toDTOs(docs, uid, now);
    }

    const historial: FilterQuery<PartidaDoc> = {
      ...mias,
      $or: [
        { estado: { $ne: EstadoPartidaGuardado.ACTIVA } },
        { finAt: { $lte: now } },
      ],
    };
    if (query.before) historial._id = { $lt: oid(query.before) };
    const docs = await PartidaModel.find(historial)
      .sort({ _id: -1 })
      .limit(HISTORIAL_LIMIT)
      .lean<PartidaDoc[]>();
    return toDTOs(docs, uid, now);
  }

  const excluidos = await BloqueoService.getExcludedUserIds(user._id);
  const filtro: FilterQuery<PartidaDoc> = {
    ...activeFilter(now),
    oculta: { $ne: true },
    creadorId: { $nin: excluidos },
  };

  if (query.ambito === "zona") {
    const coords = user.zona?.location?.coordinates;
    if (!coords?.length) {
      throw apiError(
        409,
        "Configura tu zona de juego para ver las partidas cercanas",
        "SIN_ZONA"
      );
    }
    filtro.location = withinRadius(coords[1], coords[0], user.zona!.radioKm);
  } else if (query.ambito === "punto") {
    filtro.location = withinRadius(query.lat, query.lng, query.radioKm);
  } else {
    filtro.spotId = oid(query.spotId);
  }

  const docs = await PartidaModel.find(filtro)
    .sort({ inicio: 1 })
    .limit(FEED_LIMIT)
    .lean<PartidaDoc[]>();
  return toDTOs(docs, uid, now);
};

/**
 * Carga una partida aplicando las reglas de visibilidad: si hay un bloqueo con
 * el creador, o está oculta por moderación y quien pregunta no participa, se
 * responde como si no existiera.
 */
const loadVisible = async (
  id: string,
  viewer: { id: string; role?: string[] }
): Promise<PartidaDoc> => {
  const p = await PartidaModel.findById(id).lean<PartidaDoc | null>();
  if (!p) throw notFound();

  const esParticipante = p.participantes.some(
    (part) => String(part.userId) === viewer.id
  );
  const elevado = isElevatedRole(viewer.role);

  if (p.oculta && !esParticipante && !elevado) throw notFound();
  if (
    !elevado &&
    String(p.creadorId) !== viewer.id &&
    (await BloqueoService.existsBetween(viewer.id, p.creadorId))
  ) {
    throw notFound();
  }
  return p;
};

const detalle = async (
  viewer: { id: string; role?: string[] },
  id: string,
  now = new Date()
) => toSingleDTO(await loadVisible(id, viewer), viewer.id, now);

/* ───────────────────────── Crear ───────────────────────── */

const assertRulesAccepted = (user: UserDoc) => {
  if (!user.normasPartidasAceptadasAt) {
    throw apiError(
      403,
      "Acepta las normas de las partidas antes de continuar",
      "NORMAS_NO_ACEPTADAS"
    );
  }
};

const crear = async (
  user: UserDoc,
  body: CrearPartidaBody,
  now = new Date()
): Promise<PartidaDTO> => {
  assertRulesAccepted(user);

  const spot = await FutbolinModel.findById(body.spotId).lean();
  if (!spot) throw new ApiError(404, "No se encontró el futbolín");

  const creadasHoy = await PartidaModel.countDocuments({
    creadorId: user._id,
    createdAt: { $gt: new Date(now.getTime() - 24 * 60 * MIN) },
  });
  if (creadasHoy >= PARTIDAS.MAX_CREATED_PER_DAY) {
    throw apiError(
      429,
      "Has creado demasiadas partidas hoy. Inténtalo mañana.",
      "LIMITE_PARTIDAS_DIA"
    );
  }

  const tiempos = computeTimes(body.cuando, now);
  const plazasMax =
    body.plazas === null ? PARTIDAS.OPEN_MATCH_MAX_PLAYERS : body.plazas + 1;

  const creada = await PartidaModel.create({
    spotId: spot._id,
    spot: {
      nombre: spot.nombre,
      ciudad: spot.ciudad,
      tipoFutbolin: spot.tipoFutbolin,
      googlePlaceId: spot.googlePlaceId,
    },
    location: { type: "Point", coordinates: spot.location!.coordinates },
    creadorId: user._id,
    tipoInicio: body.cuando.tipo,
    ...tiempos,
    plazasBuscadas: body.plazas,
    plazasMax,
    numParticipantes: 1,
    participantes: [
      { userId: user._id, rol: RolParticipante.CREADOR, joinedAt: now },
    ],
    nota: body.nota || null,
    nivel: body.nivel ?? null,
    posicionBuscada: body.posicionBuscada ?? null,
    notif: {
      fanoutEstado: FanoutEstado.PENDIENTE,
      // Solo las programadas con margen suficiente llevan recordatorio:
      // avisar "empieza en 30 min" de algo recién publicado es ruido.
      recordatorioAt:
        body.cuando.tipo === TipoInicioPartida.PROGRAMADA &&
        tiempos.inicio.getTime() - now.getTime() >= REMINDER_MIN_LEAD_MIN * MIN
          ? null
          : now,
    },
  });

  // Límite de partidas activas: se inserta y después se comprueba. Si dos
  // peticiones simultáneas se cuelan, las dos ven la misma lista ordenada y
  // solo sobrevive la que entra en el cupo; no hace falta transacción.
  const activas = await PartidaModel.find(
    { creadorId: user._id, ...activeFilter(now) },
    { _id: 1 }
  )
    .sort({ _id: 1 })
    .limit(PARTIDAS.MAX_ACTIVE_PER_CREATOR)
    .lean();
  if (!activas.some((a) => String(a._id) === String(creada._id))) {
    await PartidaModel.deleteOne({ _id: creada._id });
    throw apiError(
      409,
      `Ya tienes ${PARTIDAS.MAX_ACTIVE_PER_CREATOR} partidas activas. Cancela una o espera a que termine.`,
      "LIMITE_PARTIDAS_ACTIVAS"
    );
  }

  // Solo se avisa a la zona cuando la partida ya es definitiva
  await PartidaNotifier.onCreated(creada._id);

  return toSingleDTO(creada.toObject<PartidaDoc>(), String(user._id), now);
};

/* ───────────────────────── Apuntarse / salir ───────────────────────── */

const apuntarse = async (
  user: UserDoc,
  id: string,
  now = new Date()
): Promise<PartidaDTO> => {
  assertRulesAccepted(user);
  const uid = String(user._id);
  await loadVisible(id, { id: uid, role: user.role });

  // Una sola operación condicional: la base de datos garantiza que dos
  // personas no ocupan la última plaza a la vez.
  const actualizada = await PartidaModel.findOneAndUpdate(
    {
      _id: id,
      ...activeFilter(now),
      oculta: { $ne: true },
      cierreAt: { $gt: now },
      "participantes.userId": { $ne: user._id },
      expulsados: { $ne: user._id },
      $expr: { $lt: ["$numParticipantes", "$plazasMax"] },
    },
    {
      $push: {
        participantes: {
          userId: user._id,
          rol: RolParticipante.JUGADOR,
          joinedAt: now,
        },
      },
      $inc: { numParticipantes: 1 },
    },
    { new: true }
  ).lean<PartidaDoc | null>();

  if (actualizada) {
    await PartidaNotifier.onJoined(actualizada, user.name ?? "Alguien");
    return toSingleDTO(actualizada, uid, now);
  }

  // No se pudo: se relee una vez para explicar por qué.
  const p = await PartidaModel.findById(id).lean<PartidaDoc | null>();
  if (!p) throw notFound();
  if (p.participantes.some((part) => String(part.userId) === uid)) {
    throw apiError(409, "Ya estás apuntado a esta partida", "YA_APUNTADO");
  }
  if (p.expulsados.some((e) => String(e) === uid)) {
    throw apiError(403, "No puedes volver a esta partida", "EXPULSADO");
  }
  if (
    p.estado !== EstadoPartidaGuardado.ACTIVA ||
    p.oculta ||
    now >= p.cierreAt
  ) {
    throw apiError(410, "Esta partida ya no admite jugadores", "PARTIDA_CERRADA");
  }
  throw apiError(409, "La partida ya está completa", "PARTIDA_COMPLETA");
};

const salir = async (
  user: UserDoc,
  id: string,
  now = new Date()
): Promise<PartidaDTO> => {
  const uid = String(user._id);

  const actualizada = await PartidaModel.findOneAndUpdate(
    {
      _id: id,
      ...activeFilter(now),
      creadorId: { $ne: user._id },
      "participantes.userId": user._id,
    },
    {
      $pull: { participantes: { userId: user._id } },
      $inc: { numParticipantes: -1 },
    },
    { new: true }
  ).lean<PartidaDoc | null>();

  if (actualizada) {
    await PartidaNotifier.onLeft(actualizada, user.name ?? "Alguien");
    return toSingleDTO(actualizada, uid, now);
  }

  const p = await PartidaModel.findById(id).lean<PartidaDoc | null>();
  if (!p) throw notFound();
  if (String(p.creadorId) === uid) {
    throw apiError(
      400,
      "Eres quien creó la partida: si no puedes ir, cancélala",
      "CREADOR_NO_PUEDE_SALIR"
    );
  }
  if (!p.participantes.some((part) => String(part.userId) === uid)) {
    throw apiError(409, "No estás apuntado a esta partida", "NO_APUNTADO");
  }
  throw apiError(410, "Esta partida ya ha terminado", "PARTIDA_CERRADA");
};

/* ───────────────────────── Acciones del creador ───────────────────────── */

const expulsar = async (
  user: UserDoc,
  id: string,
  targetUserId: string,
  now = new Date()
): Promise<PartidaDTO> => {
  const uid = String(user._id);
  if (targetUserId === uid) {
    throw apiError(400, "No puedes expulsarte a ti mismo", "ACCION_INVALIDA");
  }
  const target = oid(targetUserId);

  const actualizada = await PartidaModel.findOneAndUpdate(
    {
      _id: id,
      ...activeFilter(now),
      creadorId: user._id,
      "participantes.userId": target,
    },
    {
      $pull: { participantes: { userId: target } },
      $inc: { numParticipantes: -1 },
      $addToSet: { expulsados: target },
    },
    { new: true }
  ).lean<PartidaDoc | null>();

  if (actualizada) {
    await PartidaNotifier.onExpelled(actualizada, targetUserId, now);
    return toSingleDTO(actualizada, uid, now);
  }

  const p = await PartidaModel.findById(id).lean<PartidaDoc | null>();
  if (!p) throw notFound();
  if (String(p.creadorId) !== uid) {
    throw apiError(
      403,
      "Solo quien creó la partida puede expulsar jugadores",
      "NO_ES_CREADOR"
    );
  }
  if (!p.participantes.some((part) => String(part.userId) === targetUserId)) {
    throw apiError(409, "Ese jugador no está en la partida", "NO_APUNTADO");
  }
  throw apiError(410, "Esta partida ya ha terminado", "PARTIDA_CERRADA");
};

const cancelar = async (
  viewer: { id: string; role?: string[]; name?: string | null },
  id: string,
  now = new Date()
): Promise<PartidaDTO> => {
  const elevado = isElevatedRole(viewer.role);
  const filtro: FilterQuery<PartidaDoc> = { _id: id, ...activeFilter(now) };
  if (!elevado) filtro.creadorId = oid(viewer.id);

  const actualizada = await PartidaModel.findOneAndUpdate(
    filtro,
    {
      $set: {
        estado: EstadoPartidaGuardado.CANCELADA,
        canceladaAt: now,
        canceladaPor: oid(viewer.id),
      },
    },
    { new: true }
  ).lean<PartidaDoc | null>();

  if (actualizada) {
    await PartidaNotifier.onCancelled(
      actualizada,
      viewer.id,
      elevado && String(actualizada.creadorId) !== viewer.id
        ? "Un administrador"
        : viewer.name ?? "El organizador"
    );
    return toSingleDTO(actualizada, viewer.id, now);
  }

  const p = await PartidaModel.findById(id).lean<PartidaDoc | null>();
  if (!p) throw notFound();
  if (!elevado && String(p.creadorId) !== viewer.id) {
    throw apiError(
      403,
      "Solo quien creó la partida puede cancelarla",
      "NO_ES_CREADOR"
    );
  }
  throw apiError(410, "Esta partida ya ha terminado", "PARTIDA_CERRADA");
};

/* ───────────────────────── Configuración ───────────────────────── */

const config = (): PartidasConfigDTO => ({
  radiosKm: [...RADIOS_ZONA_KM],
  radioDefaultKm: RADIO_ZONA_DEFAULT_KM,
  notaMax: NOTA_PARTIDA_MAX,
  mensajeMax: MENSAJE_PARTIDA_MAX,
  plazasMin: PLAZAS_MIN,
  plazasMax: PLAZAS_MAX,
  maxPartidasActivas: PARTIDAS.MAX_ACTIVE_PER_CREATOR,
  programadaMinMinutos: PROGRAMADA_MIN_MINUTOS,
  programadaMaxDias: PROGRAMADA_MAX_DIAS,
});

export const PartidaService = {
  config,
  feed,
  detalle,
  crear,
  apuntarse,
  salir,
  expulsar,
  cancelar,
  loadVisible,
  toDTOs,
};
