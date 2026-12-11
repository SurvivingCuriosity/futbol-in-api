import { PlataformaDispositivo } from "futbol-in-core/enum";
import { HydratedDocument, InferSchemaType, model, Schema } from "mongoose";

/** Un dispositivo con la app instalada y permiso de notificaciones */
const DispositivoSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    /** Token del dispositivo (FCM en Android, APNs en iOS). Identifica una instalación de la app. */
    token: { type: String, required: true },
    plataforma: {
      type: String,
      enum: Object.values(PlataformaDispositivo),
      required: true,
    },
    appVersion: { type: String },
    lastSeenAt: { type: Date, required: true },
  },
  { timestamps: true }
);

DispositivoSchema.index({ token: 1 }, { unique: true });
DispositivoSchema.index({ userId: 1 });

export type Dispositivo = InferSchemaType<typeof DispositivoSchema>;
export type DispositivoDoc = HydratedDocument<Dispositivo>;
export const DispositivoModel = model<DispositivoDoc>(
  "Dispositivo",
  DispositivoSchema
);
