import { PARTIDAS } from "@/config/partidas";
import { DispositivoService } from "@/modules/Dispositivos/dispositivo.service";
import { BloqueoService } from "@/modules/Moderacion/bloqueo.service";
import {
  FanoutEstado,
  PartidaDoc,
  PartidaModel,
} from "@/modules/Partidas/partida.model";
import { UserModel } from "@/modules/User/user.model";
import { MadridTime } from "@/utils/madridTime";
import {
  EstadoPartidaGuardado,
  TipoInicioPartida,
  TipoNotificacion,
  UserStatus,
} from "futbol-in-core/enum";
import { RADIO_ZONA_MAX_KM } from "futbol-in-core/schemas";
import { Types } from "mongoose";
import { NotifCuotaModel } from "./notificacion.models";
import { NotificacionService } from "./notificacion.service";
import { PartidaTexts } from "./partida.texts";

const MIN = 60 * 1000;
/** Un envío "en curso" más antiguo que esto se considera interrumpido y se reintenta */
const STALE_CLAIM_MS = 10 * MIN;
const QUOTA_TTL_MS = 3 * 24 * 60 * MIN;

const setEstado = (id: Types.ObjectId, estado: FanoutEstado) =>
  PartidaModel.updateOne({ _id: id }, { $set: { "notif.fanoutEstado": estado } });

/**
 * Usuarios cuya zona de juego contiene el futbolín de la partida.
 * Cada usuario tiene su propio radio: se buscan todos los que están dentro del
 * radio máximo y se descartan aquellos a los que el futbolín les queda fuera del suyo.
 */
const findAudience = async (partida: PartidaDoc): Promise<Types.ObjectId[]> => {
  const excluded = await BloqueoService.getExcludedUserIds(partida.creadorId);

  const rows = await UserModel.aggregate<{ _id: Types.ObjectId }>([
    {
      $geoNear: {
        near: {
          type: "Point",
          coordinates: partida.location!.coordinates as [number, number],
        },
        key: "zona.location",
        spherical: true,
        maxDistance: RADIO_ZONA_MAX_KM * 1000,
        distanceField: "dist",
        query: {
          status: UserStatus.DONE,
          suspendido: { $ne: true },
          // Quien no tiene el campo (usuarios antiguos) tiene los avisos activados
          "notificaciones.partidasZona": { $ne: false },
          _id: { $nin: [partida.creadorId, ...excluded] },
        },
      },
    },
    { $match: { $expr: { $lte: ["$dist", "$zona.radioM"] } } },
    { $project: { _id: 1 } },
  ]);
  return rows.map((r) => r._id);
};

/**
 * Aplica el tope diario. Devuelve los usuarios a los que sí se puede avisar.
 * Cada usuario consume cupo como mucho una vez por partida, así que repetir el
 * envío tras un fallo no avisa dos veces a nadie.
 */
const reserveQuota = async (
  userIds: string[],
  partidaId: Types.ObjectId,
  now: Date
): Promise<string[]> => {
  if (userIds.length === 0) return [];
  const dia = MadridTime.dayKey(now);
  const expireAt = new Date(now.getTime() + QUOTA_TTL_MS);

  const ops = userIds.map((userId) => ({
    updateOne: {
      filter: {
        userId: new Types.ObjectId(userId),
        dia,
        count: { $lt: PARTIDAS.MAX_ZONE_PUSHES_PER_DAY },
        partidaIds: { $ne: partidaId },
      },
      update: {
        $inc: { count: 1 },
        $push: { partidaIds: partidaId },
        $setOnInsert: { expireAt },
      },
      upsert: true,
    },
  }));

  const rejected = new Set<number>();
  try {
    await NotifCuotaModel.bulkWrite(ops, { ordered: false });
  } catch (err) {
    // Quien ya llegó al tope (o ya fue avisado de esta partida) no encaja en el
    // filtro; el intento de crear un segundo registro choca con el índice único.
    const writeErrors = (err as { writeErrors?: { index: number; code: number }[] })
      .writeErrors;
    if (!writeErrors) throw err;
    for (const e of [writeErrors].flat()) {
      if (e.code !== 11000) throw err;
      rejected.add(e.index);
    }
  }
  return userIds.filter((_, i) => !rejected.has(i));
};

/**
 * Envía el aviso "partida nueva en tu zona". Es seguro llamarlo varias veces y
 * desde varios procesos a la vez: solo uno lo ejecuta. Lo llama la creación de
 * la partida y, como red de seguridad, la tarea programada.
 */
const run = async (
  partidaId: string | Types.ObjectId,
  now = new Date()
): Promise<{ estado: FanoutEstado; enviados: number }> => {
  const partida = await PartidaModel.findById(partidaId).lean<PartidaDoc | null>();
  if (!partida) return { estado: FanoutEstado.OMITIDO, enviados: 0 };

  const estado = partida.notif?.fanoutEstado as FanoutEstado;
  const staleBefore = new Date(now.getTime() - STALE_CLAIM_MS);
  const interrupted =
    estado === FanoutEstado.ENVIANDO &&
    !!partida.notif?.fanoutClaimAt &&
    partida.notif.fanoutClaimAt < staleBefore;
  const pending =
    estado === FanoutEstado.PENDIENTE || estado === FanoutEstado.DIFERIDO;
  if (!pending && !interrupted) return { estado, enviados: 0 };

  // Ya no tiene sentido avisar: cancelada, oculta o sin poder apuntarse
  if (
    partida.estado !== EstadoPartidaGuardado.ACTIVA ||
    partida.oculta ||
    now >= partida.cierreAt
  ) {
    await setEstado(partida._id, FanoutEstado.OMITIDO);
    return { estado: FanoutEstado.OMITIDO, enviados: 0 };
  }

  if (MadridTime.isQuietHours(now)) {
    // De noche no se avisa. Una programada que aún no ha empezado se avisará
    // por la mañana; una inmediata se queda sin aviso (sigue viéndose en la app).
    const defer =
      partida.tipoInicio === TipoInicioPartida.PROGRAMADA && now < partida.inicio;
    const next = defer ? FanoutEstado.DIFERIDO : FanoutEstado.OMITIDO;
    await setEstado(partida._id, next);
    return { estado: next, enviados: 0 };
  }

  // Reserva del envío: si otro proceso se adelanta, este no hace nada.
  const claimed = await PartidaModel.findOneAndUpdate(
    {
      _id: partida._id,
      $or: [
        {
          "notif.fanoutEstado": {
            $in: [FanoutEstado.PENDIENTE, FanoutEstado.DIFERIDO],
          },
        },
        {
          "notif.fanoutEstado": FanoutEstado.ENVIANDO,
          "notif.fanoutClaimAt": { $lt: staleBefore },
        },
      ],
    },
    {
      $set: {
        "notif.fanoutEstado": FanoutEstado.ENVIANDO,
        "notif.fanoutClaimAt": now,
      },
    },
    { new: true }
  ).lean<PartidaDoc | null>();
  if (!claimed) return { estado: FanoutEstado.ENVIANDO, enviados: 0 };

  const audience = await findAudience(claimed);

  // Solo consume cupo quien tiene algún dispositivo donde recibir el aviso
  const devices = await DispositivoService.findTokensByUsers(audience);
  const reachable = [...new Set(devices.map((d) => d.userId))];
  const allowed = await reserveQuota(reachable, claimed._id, now);

  const creador = await UserModel.findById(claimed.creadorId, { name: 1 }).lean();
  const enviados =
    allowed.length === 0
      ? 0
      : await NotificacionService.enviar(allowed, {
          tipo: TipoNotificacion.PARTIDA_NUEVA_ZONA,
          partidaId: String(claimed._id),
          ...PartidaTexts.nuevaEnZona(claimed, creador?.name ?? "Alguien", now),
        });

  await PartidaModel.updateOne(
    { _id: claimed._id },
    {
      $set: {
        "notif.fanoutEstado": FanoutEstado.HECHO,
        "notif.fanoutEnviados": enviados,
      },
    }
  );
  return { estado: FanoutEstado.HECHO, enviados };
};

/** Partidas con el aviso de zona pendiente, diferido o interrumpido */
const findPendingIds = async (now = new Date()): Promise<Types.ObjectId[]> => {
  const docs = await PartidaModel.find(
    {
      $or: [
        {
          "notif.fanoutEstado": {
            $in: [FanoutEstado.PENDIENTE, FanoutEstado.DIFERIDO],
          },
        },
        {
          "notif.fanoutEstado": FanoutEstado.ENVIANDO,
          "notif.fanoutClaimAt": { $lt: new Date(now.getTime() - STALE_CLAIM_MS) },
        },
      ],
    },
    { _id: 1 }
  )
    .limit(200)
    .lean();
  return docs.map((d) => d._id);
};

export const FanoutService = { run, findPendingIds, findAudience };
