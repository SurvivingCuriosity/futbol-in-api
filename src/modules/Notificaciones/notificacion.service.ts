import { PushMessage, PushSender } from "@/infra/push.service";
import { WebPushSender } from "@/infra/webpush.service";
import { DispositivoService } from "@/modules/Dispositivos/dispositivo.service";
import {
  CanalAndroid,
  PlataformaDispositivo,
  TipoNotificacion,
} from "futbol-in-core/enum";
import { buildEquiposUrl, buildPartidaUrl, buildTorneoUrl } from "futbol-in-core/helpers";
import { Types } from "mongoose";

/** A qué se refiere el aviso: decide qué pantalla abre y con cuáles se agrupa */
type Destino =
  | { partidaId: string }
  | { torneoId: string; partidoId?: string }
  | { equipoId: string };

export type Notificacion = { tipo: TipoNotificacion; title: string; body: string } & Destino;

/** Los ids que viajan en `data` (sin campos vacíos: FCM los mandaría como "undefined"), la ruta y el hilo */
const destinoDe = (n: Notificacion) => {
  if ("partidaId" in n) {
    return {
      ids: { partidaId: n.partidaId },
      url: buildPartidaUrl(n.partidaId, n.tipo === TipoNotificacion.CHAT_MENSAJE),
      hilo: n.partidaId,
    };
  }
  if ("torneoId" in n) {
    return {
      ids: { torneoId: n.torneoId, ...(n.partidoId && { partidoId: n.partidoId }) },
      url: buildTorneoUrl(n.torneoId, n.partidoId),
      hilo: n.torneoId,
    };
  }
  return { ids: { equipoId: n.equipoId }, url: buildEquiposUrl(), hilo: n.equipoId };
};

const CHANNEL: Record<TipoNotificacion, CanalAndroid> = {
  [TipoNotificacion.PARTIDA_NUEVA_ZONA]: CanalAndroid.PARTIDAS_ZONA,
  [TipoNotificacion.PARTIDA_APUNTADO]: CanalAndroid.MIS_PARTIDAS,
  [TipoNotificacion.PARTIDA_SALIDA]: CanalAndroid.MIS_PARTIDAS,
  [TipoNotificacion.PARTIDA_EXPULSADO]: CanalAndroid.MIS_PARTIDAS,
  [TipoNotificacion.PARTIDA_CANCELADA]: CanalAndroid.MIS_PARTIDAS,
  [TipoNotificacion.PARTIDA_RECORDATORIO]: CanalAndroid.MIS_PARTIDAS,
  [TipoNotificacion.CHAT_MENSAJE]: CanalAndroid.CHAT,
  [TipoNotificacion.TORNEO_TE_TOCA]: CanalAndroid.TORNEOS,
  [TipoNotificacion.TORNEO_CONFIRMAR]: CanalAndroid.TORNEOS,
  [TipoNotificacion.TORNEO_RESULTADO_RECHAZADO]: CanalAndroid.TORNEOS,
  [TipoNotificacion.EQUIPO_INVITACION]: CanalAndroid.TORNEOS,
};

const buildMessage = (
  d: { token: string; plataforma: PlataformaDispositivo },
  n: Notificacion
): PushMessage => {
  const { ids, url, hilo } = destinoDe(n);
  return {
  to: d.token,
  plataforma: d.plataforma,
  title: n.title,
  body: n.body,
  data: { v: 1, tipo: n.tipo, ...ids, url },
  channelId: CHANNEL[n.tipo],
  // Los avisos de zona son informativos; los de tus partidas, inmediatos
  priority: n.tipo === TipoNotificacion.PARTIDA_NUEVA_ZONA ? "default" : "high",
  threadId: hilo,
  };
};

/**
 * La pantalla de la web a la que lleva el aviso, o null si la web no tiene esa pantalla
 * (las partidas solo existen en la app): esos avisos no se mandan a los navegadores.
 */
const rutaWeb = (n: Notificacion) => {
  if ("torneoId" in n) return `/app/torneos/${n.torneoId}`;
  if ("equipoId" in n) return "/app/equipos";
  return null;
};

/** El mismo aviso, a los navegadores de esos usuarios. Devuelve cuántos lo aceptaron. */
const enviarWeb = async (userIds: (string | Types.ObjectId)[], n: Notificacion) => {
  const url = rutaWeb(n);
  if (!url || !WebPushSender.clavePublica()) return 0;
  const suscripciones = await DispositivoService.findWebByUsers(userIds);
  if (suscripciones.length === 0) return 0;
  const results = await WebPushSender.send(suscripciones, { title: n.title, body: n.body, url, tag: destinoDe(n).hilo });
  await DispositivoService.deleteWebByEndpoints(results.filter((r) => r.caducada).map((r) => r.endpoint));
  for (const r of results) {
    if (!r.ok && !r.caducada) console.error(`[push web] ${n.tipo} no enviado: ${r.error}`);
  }
  return results.filter((r) => r.ok).length;
};

/**
 * Envía una notificación a todos los dispositivos (móviles y navegadores) de los usuarios indicados.
 * Devuelve cuántos dispositivos la aceptaron. Da de baja los dispositivos que
 * el servicio de envío indica que ya no existen.
 */
const enviar = async (
  userIds: (string | Types.ObjectId)[],
  notificacion: Notificacion
): Promise<number> => {
  const [moviles, web] = await Promise.all([enviarMoviles(userIds, notificacion), enviarWeb(userIds, notificacion)]);
  return moviles + web;
};

/** A las apps. Da de baja los dispositivos que el servicio de envío indica que ya no existen. */
const enviarMoviles = async (
  userIds: (string | Types.ObjectId)[],
  notificacion: Notificacion
): Promise<number> => {
  const devices = await DispositivoService.findTokensByUsers(userIds);
  if (devices.length === 0) return 0;

  const results = await PushSender.send(
    devices.map((d) => buildMessage(d, notificacion))
  );

  const dead = results
    .filter((r) => !r.ok && r.deviceNotRegistered)
    .map((r) => r.token);
  await DispositivoService.deleteByTokens(dead);

  const accepted = results.filter((r) => r.ok);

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

export const NotificacionService = { enviar, enviarSinFallar };
