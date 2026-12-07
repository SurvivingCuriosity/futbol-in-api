import { CanalAndroid } from "futbol-in-core/enum";
import { PushData } from "futbol-in-core/types";
import { Expo, ExpoPushMessage } from "expo-server-sdk";

export interface PushMessage {
  /** Token de Expo del dispositivo */
  to: string;
  title: string;
  body: string;
  data: PushData;
  channelId: CanalAndroid;
  priority: "default" | "high";
  /** Agrupa los avisos de una misma partida en el móvil */
  threadId?: string;
}

/** Resultado inmediato de enviar un mensaje (un "ticket" de Expo) */
export type PushTicketResult =
  | { token: string; ok: true; ticketId: string }
  | { token: string; ok: false; deviceNotRegistered: boolean; error: string };

/** Resultado final de la entrega, disponible unos minutos después */
export type PushReceiptResult =
  | { ok: true }
  | { ok: false; deviceNotRegistered: boolean; error: string };

// Con "enhanced push security" activado en Expo, el token es obligatorio.
const expo = new Expo(
  process.env.EXPO_ACCESS_TOKEN
    ? { accessToken: process.env.EXPO_ACCESS_TOKEN }
    : {}
);

/** Envía los mensajes a Expo en lotes. Nunca lanza: un lote fallido se devuelve como error. */
const send = async (messages: PushMessage[]): Promise<PushTicketResult[]> => {
  const valid = messages.filter((m) => Expo.isExpoPushToken(m.to));
  const results: PushTicketResult[] = messages
    .filter((m) => !Expo.isExpoPushToken(m.to))
    .map((m) => ({
      token: m.to,
      ok: false,
      // Un token con formato inválido nunca va a funcionar: se trata como dado de baja
      deviceNotRegistered: true,
      error: "InvalidToken",
    }));

  const expoMessages: ExpoPushMessage[] = valid.map((m) => ({
    to: m.to,
    title: m.title,
    body: m.body,
    data: { ...m.data },
    channelId: m.channelId,
    priority: m.priority,
    threadId: m.threadId,
    sound: "default",
  }));

  let offset = 0;
  for (const chunk of expo.chunkPushNotifications(expoMessages)) {
    const tokens = valid.slice(offset, offset + chunk.length).map((m) => m.to);
    offset += chunk.length;
    try {
      const tickets = await expo.sendPushNotificationsAsync(chunk);
      tickets.forEach((ticket, i) => {
        if (ticket.status === "ok") {
          results.push({ token: tokens[i], ok: true, ticketId: ticket.id });
        } else {
          results.push({
            token: tokens[i],
            ok: false,
            deviceNotRegistered: ticket.details?.error === "DeviceNotRegistered",
            error: ticket.details?.error ?? ticket.message,
          });
        }
      });
    } catch (err) {
      console.error("[push] Error enviando un lote a Expo:", err);
      for (const token of tokens) {
        results.push({
          token,
          ok: false,
          deviceNotRegistered: false,
          error: "SendFailed",
        });
      }
    }
  }
  return results;
};

/** Recibos de entrega para un conjunto de tickets. Los que aún no existen no aparecen. */
const getReceipts = async (
  ticketIds: string[]
): Promise<Record<string, PushReceiptResult>> => {
  const out: Record<string, PushReceiptResult> = {};
  for (const chunk of expo.chunkPushNotificationReceiptIds(ticketIds)) {
    const receipts = await expo.getPushNotificationReceiptsAsync(chunk);
    for (const [id, receipt] of Object.entries(receipts)) {
      out[id] =
        receipt.status === "ok"
          ? { ok: true }
          : {
              ok: false,
              deviceNotRegistered:
                receipt.details?.error === "DeviceNotRegistered",
              error: receipt.details?.error ?? receipt.message,
            };
    }
  }
  return out;
};

export const PushSender = { send, getReceipts };
