import { PartidaNotifier } from "@/modules/Notificaciones/partida.notifier";
import { EstadoPartidaGuardado } from "futbol-in-core/enum";
import { FilterQuery, Types } from "mongoose";
import { PartidaDoc, PartidaModel } from "./partida.model";

type Id = string | Types.ObjectId;
const oid = (id: Id) => new Types.ObjectId(String(id));

/**
 * Operaciones en bloque sobre las partidas de un usuario, para cuando deja de
 * poder participar: cuenta eliminada, cuenta suspendida o bloqueo entre dos usuarios.
 */

/** Cancela todas las partidas activas creadas por el usuario y avisa a los apuntados */
const cancelActiveCreatedBy = async (
  userId: Id,
  actorId: Id,
  actorName: string,
  now = new Date()
): Promise<number> => {
  const activas = await PartidaModel.find(
    {
      creadorId: oid(userId),
      estado: EstadoPartidaGuardado.ACTIVA,
      finAt: { $gt: now },
    },
    { _id: 1 }
  ).lean();

  let canceladas = 0;
  for (const { _id } of activas) {
    const updated = await PartidaModel.findOneAndUpdate(
      { _id, estado: EstadoPartidaGuardado.ACTIVA },
      {
        $set: {
          estado: EstadoPartidaGuardado.CANCELADA,
          canceladaAt: now,
          canceladaPor: oid(actorId),
        },
      },
      { new: true }
    ).lean<PartidaDoc | null>();
    if (!updated) continue;
    canceladas++;
    await PartidaNotifier.onCancelled(updated, String(userId), actorName);
  }
  return canceladas;
};

/**
 * Saca al usuario de las partidas activas a las que está apuntado (sin ser el
 * creador). Con `createdBy`, solo de las partidas de ese creador.
 */
const removeFromJoined = async (
  userId: Id,
  { createdBy, now = new Date() }: { createdBy?: Id; now?: Date } = {}
): Promise<number> => {
  const uid = oid(userId);
  const filter: FilterQuery<PartidaDoc> = {
    estado: EstadoPartidaGuardado.ACTIVA,
    finAt: { $gt: now },
    "participantes.userId": uid,
    creadorId: createdBy ? oid(createdBy) : { $ne: uid },
  };
  const res = await PartidaModel.updateMany(filter, {
    $pull: { participantes: { userId: uid } },
    $inc: { numParticipantes: -1 },
  });
  return res.modifiedCount;
};

export const PartidaCleanup = { cancelActiveCreatedBy, removeFromJoined };
