import { PARTIDAS } from "@/config/partidas";
import { BloqueoService } from "@/modules/Moderacion/bloqueo.service";
import { PartidaNotifier } from "@/modules/Notificaciones/partida.notifier";
import { UserDoc, UserModel } from "@/modules/User/user.model";
import { apiError } from "@/utils/ApiError";
import { isElevatedRole } from "@/utils/authz";
import { EstadoPartidaGuardado } from "futbol-in-core/enum";
import { EnviarMensajeBody, MensajesQuery } from "futbol-in-core/schemas";
import { MensajePartidaDTO, MensajesPartidaDTO } from "futbol-in-core/types";
import { FilterQuery, Types } from "mongoose";
import { MensajeDoc, MensajeModel } from "./mensaje.model";
import { PartidaDoc, PartidaModel } from "./partida.model";

const MIN = 60 * 1000;
const RETENTION_DAYS = 30;

const isParticipant = (p: PartidaDoc, userId: string) =>
  p.participantes.some((part) => String(part.userId) === userId);

/** El chat se cierra cuando la partida termina o se cancela */
const isClosed = (p: PartidaDoc, now: Date) =>
  p.estado !== EstadoPartidaGuardado.ACTIVA || now >= p.finAt;

const loadPartida = async (id: string): Promise<PartidaDoc> => {
  const p = await PartidaModel.findById(id).lean<PartidaDoc | null>();
  if (!p) {
    throw apiError(404, "No se encontró la partida", "PARTIDA_NO_ENCONTRADA");
  }
  return p;
};

const notParticipant = () =>
  apiError(
    403,
    "Solo los jugadores apuntados pueden ver el chat",
    "NO_PARTICIPANTE"
  );

const toDTOs = async (docs: MensajeDoc[]): Promise<MensajePartidaDTO[]> => {
  const autorIds = [...new Set(docs.map((d) => String(d.autorId)))];
  const autores = await UserModel.find(
    { _id: { $in: autorIds } },
    { name: 1 }
  ).lean();
  const names = new Map(autores.map((a) => [String(a._id), a.name ?? ""]));

  return docs.map((d) => ({
    id: String(d._id),
    partidaId: String(d.partidaId),
    autorId: String(d.autorId),
    autorName: names.get(String(d.autorId)) || "Usuario eliminado",
    texto: d.texto,
    createdAt: d.createdAt.toISOString(),
    clientId: d.clientId,
  }));
};

/**
 * Mensajes de una partida, en orden cronológico:
 *  - sin cursor: los últimos `limit`
 *  - `before`: los anteriores a ese mensaje (cargar historial)
 *  - `after`: los posteriores (sondeo de novedades)
 */
const listar = async (
  user: UserDoc,
  partidaId: string,
  query: MensajesQuery,
  now = new Date()
): Promise<MensajesPartidaDTO> => {
  const uid = String(user._id);
  const partida = await loadPartida(partidaId);
  // Los administradores pueden leer el chat para revisar reportes
  if (!isParticipant(partida, uid) && !isElevatedRole(user.role)) {
    throw notParticipant();
  }

  const filter: FilterQuery<MensajeDoc> = {
    partidaId: partida._id,
    eliminado: { $ne: true },
    // No se muestran mensajes de usuarios con los que hay un bloqueo
    autorId: { $nin: await BloqueoService.getExcludedUserIds(uid) },
  };

  const ascending = !!query.after;
  if (query.after) filter._id = { $gt: new Types.ObjectId(query.after) };
  if (query.before) filter._id = { $lt: new Types.ObjectId(query.before) };

  // Se pide uno de más para saber si quedan mensajes por cargar
  const docs = await MensajeModel.find(filter)
    .sort({ _id: ascending ? 1 : -1 })
    .limit(query.limit + 1)
    .lean<MensajeDoc[]>();

  const hasMore = docs.length > query.limit;
  const page = docs.slice(0, query.limit);
  if (!ascending) page.reverse();

  return {
    mensajes: await toDTOs(page),
    hasMore,
    cerrado: isClosed(partida, now),
  };
};

const enviar = async (
  user: UserDoc,
  partidaId: string,
  body: EnviarMensajeBody,
  now = new Date()
): Promise<{ mensaje: MensajePartidaDTO; partida: PartidaDoc; nuevo: boolean }> => {
  const uid = String(user._id);
  const partida = await loadPartida(partidaId);
  if (!isParticipant(partida, uid)) throw notParticipant();
  if (isClosed(partida, now)) {
    throw apiError(
      410,
      "El chat se cerró al terminar la partida",
      "CHAT_CERRADO"
    );
  }

  // Reintento del mismo envío (mala cobertura, doble toque): se devuelve el ya guardado
  const dedupe = { partidaId: partida._id, autorId: user._id, clientId: body.clientId };
  const existing = await MensajeModel.findOne(dedupe).lean<MensajeDoc | null>();
  if (existing) {
    return { mensaje: (await toDTOs([existing]))[0], partida, nuevo: false };
  }

  const recientes = await MensajeModel.countDocuments({
    partidaId: partida._id,
    autorId: user._id,
    createdAt: { $gt: new Date(now.getTime() - MIN) },
  });
  if (recientes >= PARTIDAS.MAX_MESSAGES_PER_MIN) {
    throw apiError(
      429,
      "Estás enviando mensajes demasiado rápido. Espera un momento.",
      "LIMITE_MENSAJES"
    );
  }

  let created: MensajeDoc;
  try {
    created = (
      await MensajeModel.create({
        ...dedupe,
        texto: body.texto,
        expireAt: new Date(
          partida.finAt.getTime() + RETENTION_DAYS * 24 * 60 * MIN
        ),
      })
    ).toObject<MensajeDoc>();
  } catch (err) {
    // Dos reintentos simultáneos: el índice único deja pasar solo uno
    if ((err as { code?: number }).code !== 11000) throw err;
    const winner = await MensajeModel.findOne(dedupe).lean<MensajeDoc | null>();
    if (!winner) throw err;
    return { mensaje: (await toDTOs([winner]))[0], partida, nuevo: false };
  }

  await PartidaModel.updateOne(
    { _id: partida._id },
    { $inc: { numMensajes: 1 } }
  );

  await PartidaNotifier.onMessage(
    partida,
    uid,
    user.name ?? "Alguien",
    body.texto,
    now
  );

  return { mensaje: (await toDTOs([created]))[0], partida, nuevo: true };
};

export const MensajeService = { listar, enviar };
