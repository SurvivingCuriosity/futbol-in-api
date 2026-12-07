import { PushMessage, PushSender } from "@/infra/push.service";
import { DispositivoService } from "@/modules/Dispositivos/dispositivo.service";
import { CanalAndroid, TipoNotificacion } from "futbol-in-core/enum";
import { buildPartidaUrl } from "futbol-in-core/helpers";
import { Types } from "mongoose";
import { PushTicketModel } from "./notificacion.models";

const HOUR = 60 * 60 * 1000;
const TICKET_TTL_MS = 48 * HOUR;
/** Expo tarda unos minutos en tener el resultado de la entrega */
const RECEIPT_DELAY_MS = 15 * 60 * 1000;
const RECEIPT_BATCH = 1000;

export interface Notificacion {
  tipo: TipoNotificacion;
  title: string;
  body: string;
  partidaId: string;
}

const CHANNEL: Record<TipoNotificacion, CanalAndroid> = {
  [TipoNotificacion.PARTIDA_NUEVA_ZONA]: CanalAndroid.PARTIDAS_ZONA,
  [TipoNotificacion.PARTIDA_APUNTADO]: CanalAndroid.MIS_PARTIDAS,
  [TipoNotificacion.PARTIDA_SALIDA]: CanalAndroid.MIS_PARTIDAS,
  [TipoNotificacion.PARTIDA_EXPULSADO]: CanalAndroid.MIS_PARTIDAS,
  [TipoNotificacion.PARTIDA_CANCELADA]: CanalAndroid.MIS_PARTIDAS,
  [TipoNotificacion.PARTIDA_RECORDATORIO]: CanalAndroid.MIS_PARTIDAS,
  [TipoNotificacion.CHAT_MENSAJE]: CanalAndroid.CHAT,
};

const buildMessage = (token: string, n: Notificacion): PushMessage => ({
  to: token,
  title: n.title,
  body: n.body,
  data: {
    v: 1,
    tipo: n.tipo,
    partidaId: n.partidaId,
    url: buildPartidaUrl(n.partidaId, n.tipo === TipoNotificacion.CHAT_MENSAJE),
  },
  channelId: CHANNEL[n.tipo],
  // Los avisos de zona son informativos; los de tus partidas, inmediatos
  priority: n.tipo === TipoNotificacion.PARTIDA_NUEVA_ZONA ? "default" : "high",
  threadId: n.partidaId,
});

/**
 * Envía una notificación a todos los dispositivos de los usuarios indicados.
 * Devuelve cuántos dispositivos la aceptaron. Da de baja los dispositivos que
 * Expo indica que ya no existen.
 */
const enviar = async (
  userIds: (string | Types.ObjectId)[],
  notificacion: Notificacion
): Promise<number> => {
  const devices = await DispositivoService.findTokensByUsers(userIds);
  if (devices.length === 0) return 0;

  const results = await PushSender.send(
    devices.map((d) => buildMessage(d.token, notificacion))
  );

  const dead = results
    .filter((r) => !r.ok && r.deviceNotRegistered)
    .map((r) => r.token);
  await DispositivoService.deleteByTokens(dead);

  const accepted = results.filter((r) => r.ok);
  if (accepted.length > 0) {
    const expireAt = new Date(Date.now() + TICKET_TTL_MS);
    await PushTicketModel.insertMany(
      accepted.map((r) => ({
        ticketId: r.ok ? r.ticketId : "",
        token: r.token,
        tipo: notificacion.tipo,
        expireAt,
      }))
    );
  }

  for (const r of results) {
    if (!r.ok && !r.deviceNotRegistered) {
      console.error(`[push] ${notificacion.tipo} no enviado: ${r.error}`);
    }
  }
  return accepted.length;
};

/**
 * Igual que `enviar`, pero nunca lanza: un fallo al avisar no debe hacer que
 * falle la acción del usuario (apuntarse, escribir, cancelar…).
 */
const enviarSinFallar = async (
  userIds: (string | Types.ObjectId)[],
  notificacion: Notificacion
): Promise<number> => {
  try {
    return await enviar(userIds, notificacion);
  } catch (err) {
    console.error(`[push] Error enviando ${notificacion.tipo}:`, err);
    return 0;
  }
};

/**
 * Consulta a Expo el resultado final de los envíos y da de baja los
 * dispositivos que ya no existen. Lo ejecuta la tarea programada.
 */
const procesarRecibos = async (now = new Date()) => {
  const tickets = await PushTicketModel.find({
    createdAt: { $lte: new Date(now.getTime() - RECEIPT_DELAY_MS) },
  })
    .limit(RECEIPT_BATCH)
    .lean();
  if (tickets.length === 0) return { revisados: 0, bajas: 0 };

  const receipts = await PushSender.getReceipts(tickets.map((t) => t.ticketId));

  const dead: string[] = [];
  const done: Types.ObjectId[] = [];
  for (const ticket of tickets) {
    const receipt = receipts[ticket.ticketId];
    if (!receipt) continue; // aún no disponible: se reintenta hasta que caduque
    done.push(ticket._id);
    if (receipt.ok) continue;
    if (receipt.deviceNotRegistered) dead.push(ticket.token);
    else console.error(`[push] Entrega fallida (${ticket.tipo}): ${receipt.error}`);
  }

  await DispositivoService.deleteByTokens(dead);
  await PushTicketModel.deleteMany({ _id: { $in: done } });
  return { revisados: done.length, bajas: dead.length };
};

export const NotificacionService = { enviar, enviarSinFallar, procesarRecibos };
