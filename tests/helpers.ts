import { app } from "@/index";
import { sendResetEmail, sendVerifyEmail } from "@/infra/mailservice";
import request from "supertest";
import { vi } from "vitest";

export const api = () => request(app);

/** Último código de verificación "enviado" por email */
export const lastCode = (): string => {
  const calls = vi.mocked(sendVerifyEmail).mock.calls;
  if (calls.length === 0) throw new Error("No se ha enviado ningún código");
  return calls[calls.length - 1][1];
};

/** Último código de recuperación de contraseña "enviado" por email */
export const lastResetCode = (): string => {
  const calls = vi.mocked(sendResetEmail).mock.calls;
  if (calls.length === 0) throw new Error("No se ha enviado ningún código de recuperación");
  return calls[calls.length - 1][1];
};

type NuevoUsuario = { email?: string; username?: string; password?: string };

/** Registra un usuario por la API y verifica su email. Devuelve su token y datos. */
export const createVerifiedUser = async ({
  email = "fer@example.com",
  username = "fer",
  password = "secreta123",
}: NuevoUsuario = {}) => {
  const registro = await api()
    .post("/auth/register")
    .send({ email, username, password });
  if (registro.status !== 200) {
    throw new Error(`Registro falló: ${registro.status} ${registro.text}`);
  }

  const verificacion = await api()
    .post("/auth/verify-email")
    .send({ email, code: lastCode() });
  if (verificacion.status !== 200) {
    throw new Error(`Verificación falló: ${verificacion.status} ${verificacion.text}`);
  }

  const { token, user } = verificacion.body.data;
  return { token: token as string, user, email, username, password };
};

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export const SALAMANCA = { lat: 40.9701, lng: -5.6635 };
/** Alba de Tormes: a unos 20 km de Salamanca */
export const ALBA = { lat: 40.8246, lng: -5.5153 };
export const MADRID = { lat: 40.4168, lng: -3.7038 };

let spotSeq = 0;
/** Crea un futbolín directamente en base de datos */
export const createSpot = async (
  nombre = "Bar La Esquina",
  { lat, lng }: { lat: number; lng: number } = SALAMANCA
) => {
  const { FutbolinModel } = await import("@/modules/Futbolines/futbolin.model");
  const { DistribucionFutbolin, TipoFutbolin, TipoLugar } = await import(
    "futbol-in-core/enum"
  );
  const { Types } = await import("mongoose");
  return FutbolinModel.create({
    nombre,
    direccion: "Calle Mayor 1",
    googlePlaceId: `place-${++spotSeq}`,
    ciudad: "Salamanca, Salamanca",
    location: { type: "Point", coordinates: [lng, lat] },
    tipoLugar: Object.values(TipoLugar)[0],
    tipoFutbolin: Object.values(TipoFutbolin)[0],
    distribucion: Object.values(DistribucionFutbolin)[0],
    addedByUserId: new Types.ObjectId(),
  });
};

/**
 * Usuario listo para usar partidas: email verificado y normas aceptadas.
 * Con `zona`, además configura su zona de juego en ese punto.
 */
export const createPlayer = async (
  username: string,
  zona?: { lat: number; lng: number; radioKm?: number }
) => {
  const jugador = await createVerifiedUser({
    email: `${username}@example.com`,
    username,
  });
  await api().post("/user/normas-partidas").set(bearer(jugador.token));
  if (zona) {
    await api()
      .put("/user/zona")
      .set(bearer(jugador.token))
      .send({ origen: "ubicacion", lat: zona.lat, lng: zona.lng, radioKm: zona.radioKm ?? 15 });
  }
  return { ...jugador, id: jugador.user.id as string };
};

/** Registra un dispositivo para el usuario y devuelve su token de push */
export const registerDevice = async (player: { token: string; username: string }) => {
  const pushToken = `token-de-prueba-${player.username}`;
  await api()
    .put("/dispositivos")
    .set(bearer(player.token))
    .send({ token: pushToken, plataforma: "android" });
  return pushToken;
};

type SentPush = {
  to: string;
  title: string;
  body: string;
  channelId: string;
  priority: string;
  data: { v: number; tipo: string; url: string; partidaId?: string; torneoId?: string; partidoId?: string; equipoId?: string };
};
/** Todas las notificaciones "enviadas" desde el último reinicio de mocks */
export const sentPushes = async (): Promise<SentPush[]> => {
  const { PushSender } = await import("@/infra/push.service");
  return vi.mocked(PushSender.send).mock.calls.flatMap((c) => c[0] as SentPush[]);
};
export const clearPushes = async () => {
  const { PushSender } = await import("@/infra/push.service");
  vi.mocked(PushSender.send).mockClear();
};

type PartidaInput = {
  cuando?: { tipo: string; inicio?: string };
  plazas?: number | null;
  nota?: string;
  nivel?: string;
  posicionBuscada?: string;
};
export const publishPartida = (
  token: string,
  spotId: string,
  { cuando = { tipo: "ahora" }, plazas = 3, ...resto }: PartidaInput = {}
) =>
  api()
    .post("/partidas")
    .set(bearer(token))
    .send({ spotId, cuando, plazas, ...resto });
