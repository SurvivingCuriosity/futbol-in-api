import { sendNotification } from "web-push";

/** Una suscripción de navegador, tal como la da `PushManager.subscribe` */
export type SuscripcionPush = { endpoint: string; keys: { p256dh: string; auth: string } };

/** Lo que recibe el service worker de la web para pintar el aviso */
export type AvisoWeb = { title: string; body: string; url: string; tag?: string };

export type ResultadoWeb = { endpoint: string; ok: boolean; caducada: boolean; error?: string };

/**
 * Claves VAPID con las que la API se identifica ante los servicios de envío de los navegadores.
 * Se generan una vez (`npx web-push generate-vapid-keys`) y no se cambian: cambiarlas invalida
 * todas las suscripciones. Sin ellas, las notificaciones de la web quedan apagadas.
 */
const config = () => {
  const { VAPID_PUBLIC_KEY: publica, VAPID_PRIVATE_KEY: privada } = process.env;
  if (!publica || !privada) return null;
  return { publica, privada, contacto: process.env.VAPID_SUBJECT ?? `mailto:${process.env.FROM_EMAIL}` };
};

/** La clave pública que necesita el navegador para suscribirse, o null si la web push está apagada */
const clavePublica = () => config()?.publica ?? null;

/** Envía un aviso a cada suscripción. Nunca lanza: lo que falla se devuelve como error. */
const send = async (suscripciones: SuscripcionPush[], aviso: AvisoWeb): Promise<ResultadoWeb[]> => {
  const cfg = config();
  if (!cfg) return suscripciones.map((s) => ({ endpoint: s.endpoint, ok: false, caducada: false, error: "VapidNotConfigured" }));
  const cuerpo = JSON.stringify(aviso);
  return Promise.all(
    suscripciones.map(async (s) => {
      try {
        await sendNotification(s, cuerpo, {
          vapidDetails: { subject: cfg.contacto, publicKey: cfg.publica, privateKey: cfg.privada },
          // Un "te toca" que llega una hora tarde ya no sirve
          TTL: 60 * 60,
          urgency: "high",
        });
        return { endpoint: s.endpoint, ok: true, caducada: false };
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        // 404 y 410: el navegador ya no tiene esa suscripción
        return { endpoint: s.endpoint, ok: false, caducada: status === 404 || status === 410, error: `HTTP ${status ?? "?"}` };
      }
    })
  );
};

export const WebPushSender = { send, clavePublica };
