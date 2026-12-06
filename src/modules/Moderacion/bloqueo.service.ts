import { Types } from "mongoose";
import { BloqueoModel } from "./bloqueo.model";

type Id = string | Types.ObjectId;

/**
 * Usuarios con los que `userId` no debe cruzarse: los que ha bloqueado y los
 * que le han bloqueado a él. Se aplica a listados, detalle, chat y avisos.
 */
const getExcludedUserIds = async (userId: Id): Promise<Types.ObjectId[]> => {
  const uid = new Types.ObjectId(String(userId));
  const docs = await BloqueoModel.find(
    { $or: [{ blockerId: uid }, { blockedId: uid }] },
    { blockerId: 1, blockedId: 1 }
  ).lean();

  return docs.map((d) =>
    String(d.blockerId) === String(uid) ? d.blockedId : d.blockerId
  );
};

const existsBetween = async (a: Id, b: Id): Promise<boolean> => {
  const exists = await BloqueoModel.exists({
    $or: [
      { blockerId: a, blockedId: b },
      { blockerId: b, blockedId: a },
    ],
  });
  return !!exists;
};

export const BloqueoService = { getExcludedUserIds, existsBetween };
