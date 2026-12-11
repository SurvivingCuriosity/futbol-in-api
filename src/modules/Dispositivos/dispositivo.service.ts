import { PlataformaDispositivo } from "futbol-in-core/enum";
import { RegistrarDispositivoBody } from "futbol-in-core/schemas";
import { Types } from "mongoose";
import { DispositivoModel } from "./dispositivo.model";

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
  await DispositivoModel.deleteMany({ userId });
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
};
