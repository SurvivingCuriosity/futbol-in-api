import { PlataformaDispositivo } from "futbol-in-core/enum";
import { RegistrarDispositivoBody } from "futbol-in-core/schemas";
import { Types } from "mongoose";
import { SuscripcionPush } from "@/infra/webpush.service";
import { DispositivoModel, SuscripcionWebModel } from "./dispositivo.model";

/**
 * Registra o actualiza un dispositivo. La clave es el token: si otra cuenta
 * inicia sesión en el mismo móvil, el dispositivo pasa a ser suyo y la cuenta
 * anterior deja de recibir avisos en él.
 */
const registrar = async (userId: string, input: RegistrarDispositivoBody) => {
  await DispositivoModel.updateOne(
    { token: input.token },
    {
      $set: {
        userId: new Types.ObjectId(userId),
        plataforma: input.plataforma,
        appVersion: input.appVersion,
        lastSeenAt: new Date(),
      },
    },
    { upsert: true }
  );
};

/** Al cerrar sesión. Solo borra el dispositivo si pertenece a quien lo pide. */
const eliminar = async (userId: string, token: string) => {
  await DispositivoModel.deleteOne({ token, userId });
};

const deleteByTokens = async (tokens: string[]) => {
  if (tokens.length === 0) return;
  await DispositivoModel.deleteMany({ token: { $in: tokens } });
};

const deleteByUser = async (userId: string) => {
  await Promise.all([DispositivoModel.deleteMany({ userId }), SuscripcionWebModel.deleteMany({ userId })]);
};

/**
 * Lo mismo que `registrar`, para un navegador: la clave es su `endpoint`, y si otra cuenta
 * entra en ese navegador la suscripción pasa a ser suya.
 */
const registrarWeb = async (userId: string, s: SuscripcionPush) => {
  await SuscripcionWebModel.updateOne(
    { endpoint: s.endpoint },
    { $set: { userId: new Types.ObjectId(userId), keys: s.keys, lastSeenAt: new Date() } },
    { upsert: true }
  );
};

/** Al desactivar los avisos o cerrar sesión. Solo borra la suscripción si es de quien lo pide. */
const eliminarWeb = async (userId: string, endpoint: string) => {
  await SuscripcionWebModel.deleteOne({ endpoint, userId });
};

const deleteWebByEndpoints = async (endpoints: string[]) => {
  if (endpoints.length === 0) return;
  await SuscripcionWebModel.deleteMany({ endpoint: { $in: endpoints } });
};

const findWebByUsers = async (userIds: (string | Types.ObjectId)[]): Promise<SuscripcionPush[]> => {
  if (userIds.length === 0) return [];
  const docs = await SuscripcionWebModel.find({ userId: { $in: userIds } }, { endpoint: 1, keys: 1 }).lean();
  return docs.map((d) => ({ endpoint: d.endpoint, keys: { p256dh: d.keys!.p256dh, auth: d.keys!.auth } }));
};

/** Tokens de un conjunto de usuarios, con su dueño */
const findTokensByUsers = async (userIds: (string | Types.ObjectId)[]) => {
  if (userIds.length === 0) return [];
  const docs = await DispositivoModel.find(
    { userId: { $in: userIds } },
    { token: 1, userId: 1, plataforma: 1 }
  ).lean();
  return docs.map((d) => ({
    token: d.token,
    userId: String(d.userId),
    plataforma: d.plataforma as PlataformaDispositivo,
  }));
};

export const DispositivoService = {
  registrar,
  eliminar,
  deleteByTokens,
  deleteByUser,
  findTokensByUsers,
  registrarWeb,
  eliminarWeb,
  deleteWebByEndpoints,
  findWebByUsers,
};
