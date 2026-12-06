import { HydratedDocument, InferSchemaType, model, Schema } from "mongoose";

/** `blockerId` ha bloqueado a `blockedId`. El efecto es mutuo: ninguno ve las partidas del otro. */
const BloqueoSchema = new Schema(
  {
    blockerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    blockedId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

BloqueoSchema.index({ blockerId: 1, blockedId: 1 }, { unique: true });
BloqueoSchema.index({ blockedId: 1 });

export type Bloqueo = InferSchemaType<typeof BloqueoSchema>;
export type BloqueoDoc = HydratedDocument<Bloqueo>;
export const BloqueoModel = model<BloqueoDoc>("Bloqueo", BloqueoSchema);
