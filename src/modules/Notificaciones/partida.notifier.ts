import { PARTIDAS } from "@/config/partidas";
import { BloqueoService } from "@/modules/Moderacion/bloqueo.service";
import { PartidaDoc, PartidaModel } from "@/modules/Partidas/partida.model";
import { TipoNotificacion } from "futbol-in-core/enum";
import { Types } from "mongoose";
import { FanoutService } from "./fanout.service";
import { NotificacionService } from "./notificacion.service";
import { PartidaTexts } from "./partida.texts";

/** Tiempo máximo que la creación de una partida espera al envío del aviso de zona */
const FANOUT_BUDGET_MS = 2000;

/**
 * Avisos que provocan las acciones sobre una partida. Ninguna de estas
 * funciones lanza: si un aviso falla, la acción del usuario ya está hecha.
 */
const safely = async (label: string, fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    console.error(`[notifier] ${label}:`, err);
  }
};

const othersThan = (p: PartidaDoc, userId: string) =>
  p.participantes
    .map((part) => String(part.userId))
    .filter((id) => id !== userId);

/**
 * Aviso a la zona. Se intenta antes de responder (Cloud Run no garantiza CPU
 * después), pero sin retrasar la respuesta más de un par de segundos: si no da
 * tiempo, la tarea programada lo completa.
 */
const onCreated = (partidaId: Types.ObjectId) =>
  safely("aviso de zona", () =>
    Promise.race([
      FanoutService.run(partidaId),
      new Promise((resolve) => setTimeout(resolve, FANOUT_BUDGET_MS)),
    ])
  );

const onJoined = (p: PartidaDoc, jugador: string) =>
  safely("apuntado", () =>
    NotificacionService.enviar([p.creadorId], {
      tipo: TipoNotificacion.PARTIDA_APUNTADO,
      partidaId: String(p._id),
      ...PartidaTexts.apuntado(p, jugador),
    })
  );

const onLeft = (p: PartidaDoc, jugador: string) =>
  safely("salida", () =>
    NotificacionService.enviar([p.creadorId], {
      tipo: TipoNotificacion.PARTIDA_SALIDA,
      partidaId: String(p._id),
      ...PartidaTexts.salida(p, jugador),
    })
  );

const onExpelled = (p: PartidaDoc, targetUserId: string, now: Date) =>
  safely("expulsado", () =>
    NotificacionService.enviar([targetUserId], {
      tipo: TipoNotificacion.PARTIDA_EXPULSADO,
      partidaId: String(p._id),
      ...PartidaTexts.expulsado(p, now),
    })
  );

/** A todos los apuntados menos a quien cancela */
const onCancelled = (p: PartidaDoc, actorId: string, actorName: string) =>
  safely("cancelada", () =>
    NotificacionService.enviar(othersThan(p, actorId), {
      tipo: TipoNotificacion.PARTIDA_CANCELADA,
      partidaId: String(p._id),
      ...PartidaTexts.cancelada(p, actorName),
    })
  );

/**
 * Mensaje nuevo en el chat: al resto de participantes, como mucho un aviso por
 * persona y partida cada minuto (el resto de mensajes se ven al abrir el chat).
 */
const onMessage = (
  p: PartidaDoc,
  autorId: string,
  autorName: string,
  texto: string,
  now = new Date()
) =>
  safely("mensaje de chat", async () => {
    const excluded = new Set(
      (await BloqueoService.getExcludedUserIds(autorId)).map(String)
    );
    const candidates = othersThan(p, autorId).filter((id) => !excluded.has(id));
    const threshold = new Date(
      now.getTime() - PARTIDAS.CHAT_PUSH_INTERVAL_S * 1000
    );

    // Marca "avisado ahora" solo si no se le avisó hace poco. Al ser una
    // operación condicional, dos mensajes simultáneos no generan dos avisos.
    const recipients: string[] = [];
    for (const userId of candidates) {
      const res = await PartidaModel.updateOne(
        {
          _id: p._id,
          participantes: {
            $elemMatch: {
              userId: new Types.ObjectId(userId),
              $or: [
                { ultimoPushChatAt: { $exists: false } },
                { ultimoPushChatAt: null },
                { ultimoPushChatAt: { $lt: threshold } },
              ],
            },
          },
        },
        { $set: { "participantes.$.ultimoPushChatAt": now } }
      );
      if (res.modifiedCount === 1) recipients.push(userId);
    }

    if (recipients.length === 0) return;
    await NotificacionService.enviar(recipients, {
      tipo: TipoNotificacion.CHAT_MENSAJE,
      partidaId: String(p._id),
      ...PartidaTexts.mensaje(p, autorName, texto),
    });
  });

export const PartidaNotifier = {
  onCreated,
  onJoined,
  onLeft,
  onExpelled,
  onCancelled,
  onMessage,
};
