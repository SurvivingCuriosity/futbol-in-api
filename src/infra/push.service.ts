import { CanalAndroid, PlataformaDispositivo } from "futbol-in-core/enum";
import { PushData } from "futbol-in-core/types";
import { getApps, initializeApp } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";
import http2 from "node:http2";
import { importPKCS8, SignJWT } from "jose";

export interface PushMessage {
  /** Token del dispositivo: de FCM en Android, de APNs en iOS */
  to: string;
  plataforma: PlataformaDispositivo;
  title: string;
  body: string;
  data: PushData;
  channelId: CanalAndroid;
  priority: "default" | "high";
  /** Agrupa los avisos de una misma partida en el móvil */
  threadId?: string;
}

export type PushResult =
  | { token: string; ok: true }
  | { token: string; ok: false; deviceNotRegistered: boolean; error: string };

const fail = (token: string, error: string, deviceNotRegistered = false): PushResult => ({
  token,
  ok: false,
  deviceNotRegistered,
  error,
});

/* —— Android: Firebase Cloud Messaging —— */

const FCM_BATCH = 500;
const FCM_DEAD = [
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
];

// En Cloud Run usa la cuenta de servicio del propio servicio; en local,
// `gcloud auth application-default login`.
const messaging = () => {
  const app =
    getApps()[0] ?? initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID });
  return getMessaging(app);
};

/** FCM solo admite texto en `data` */
const stringData = (data: PushData): Record<string, string> =>
  Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)]));

const sendAndroid = async (messages: PushMessage[]): Promise<PushResult[]> => {
  const results: PushResult[] = [];
  for (let i = 0; i < messages.length; i += FCM_BATCH) {
    const chunk = messages.slice(i, i + FCM_BATCH);
    try {
      const res = await messaging().sendEach(
        chunk.map((m) => ({
          token: m.to,
          notification: { title: m.title, body: m.body },
          data: stringData(m.data),
          android: {
            priority: m.priority === "high" ? ("high" as const) : ("normal" as const),
            notification: { channelId: m.channelId, sound: "default" },
          },
        }))
      );
      res.responses.forEach((r, j) => {
        const token = chunk[j].to;
        if (r.success) return results.push({ token, ok: true });
        const code = r.error?.code ?? "unknown";
        results.push(fail(token, code, FCM_DEAD.includes(code)));
      });
    } catch (err) {
      console.error("[push] Error enviando un lote a FCM:", err);
      for (const m of chunk) results.push(fail(m.to, "SendFailed"));
    }
  }
  return results;
};

/* —— iOS: directo a Apple (APNs), sin pasar por Firebase —— */

const APNS_DEAD = ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"];
/** Apple exige renovar el token del proveedor antes de 60 min y no más de una vez cada 20 */
const APNS_JWT_MS = 50 * 60 * 1000;
let apnsJwt: { value: string; at: number } | null = null;

const apnsConfig = () => {
  const { APNS_TEAM_ID, APNS_KEY_ID, APNS_KEY_P8, APNS_TOPIC } = process.env;
  if (!APNS_TEAM_ID || !APNS_KEY_ID || !APNS_KEY_P8 || !APNS_TOPIC) return null;
  return {
    teamId: APNS_TEAM_ID,
    keyId: APNS_KEY_ID,
    keyP8: APNS_KEY_P8,
    topic: APNS_TOPIC,
    host: process.env.APNS_HOST ?? "https://api.push.apple.com",
  };
};

const getApnsJwt = async (cfg: NonNullable<ReturnType<typeof apnsConfig>>) => {
  if (apnsJwt && Date.now() - apnsJwt.at < APNS_JWT_MS) return apnsJwt.value;
  const key = await importPKCS8(cfg.keyP8.replace(/\\n/g, "\n"), "ES256");
  const value = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: cfg.keyId })
    .setIssuer(cfg.teamId)
    .setIssuedAt()
    .sign(key);
  apnsJwt = { value, at: Date.now() };
  return value;
};

const sendIos = async (messages: PushMessage[]): Promise<PushResult[]> => {
  if (messages.length === 0) return [];
  const cfg = apnsConfig();
  if (!cfg) return messages.map((m) => fail(m.to, "ApnsNotConfigured"));

  let client: http2.ClientHttp2Session;
  let jwt: string;
  try {
    jwt = await getApnsJwt(cfg);
    client = http2.connect(cfg.host);
    client.on("error", (err) => console.error("[push] Conexión con APNs:", err));
  } catch (err) {
    console.error("[push] No se pudo preparar el envío a APNs:", err);
    return messages.map((m) => fail(m.to, "SendFailed"));
  }

  const one = (m: PushMessage) =>
    new Promise<PushResult>((resolve) => {
      const req = client.request({
        ":method": "POST",
        ":path": `/3/device/${m.to}`,
        authorization: `bearer ${jwt}`,
        "apns-topic": cfg.topic,
        "apns-push-type": "alert",
        "apns-priority": m.priority === "high" ? "10" : "5",
      });
      let status = 0;
      let raw = "";
      req.setTimeout(10_000, () => req.close());
      req.on("response", (h) => (status = Number(h[":status"])));
      req.on("data", (c) => (raw += c));
      req.on("error", () => resolve(fail(m.to, "SendFailed")));
      req.on("close", () => {
        if (status === 200) return resolve({ token: m.to, ok: true });
        let reason = `HTTP ${status}`;
        try {
          reason = JSON.parse(raw).reason ?? reason;
        } catch {
          /* sin cuerpo */
        }
        resolve(fail(m.to, reason, status === 410 || APNS_DEAD.includes(reason)));
      });
      req.end(
        JSON.stringify({
          aps: {
            alert: { title: m.title, body: m.body },
            sound: "default",
            "thread-id": m.threadId,
          },
          // expo-notifications lee los datos del aviso en la clave `body`
          body: m.data,
        })
      );
    });

  try {
    return await Promise.all(messages.map(one));
  } finally {
    client.close();
  }
};

/** Envía los mensajes. Nunca lanza: lo que falla se devuelve como error. */
const send = async (messages: PushMessage[]): Promise<PushResult[]> => {
  const ios = messages.filter((m) => m.plataforma === PlataformaDispositivo.IOS);
  const android = messages.filter((m) => m.plataforma !== PlataformaDispositivo.IOS);
  const [a, b] = await Promise.all([sendAndroid(android), sendIos(ios)]);
  return [...a, ...b];
};

export const PushSender = { send };
