import { HydratedDocument, InferSchemaType, model, Schema } from "mongoose";

/**
 * Avisos de "partida nueva en tu zona" enviados a un usuario en un día (hora
 * de Madrid). Garantiza el tope diario y que una misma partida no se avise dos veces.
 */
const NotifCuotaSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  /** "YYYY-MM-DD" en hora de Madrid */
  dia: { type: String, required: true },
  count: { type: Number, default: 0 },
  partidaIds: { type: [Schema.Types.ObjectId], default: [] },
  expireAt: { type: Date, required: true },
});
NotifCuotaSchema.index({ userId: 1, dia: 1 }, { unique: true });
NotifCuotaSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export type NotifCuotaDoc = HydratedDocument<InferSchemaType<typeof NotifCuotaSchema>>;
export const NotifCuotaModel = model<NotifCuotaDoc>("NotifCuota", NotifCuotaSchema);
