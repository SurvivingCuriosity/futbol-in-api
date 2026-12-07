import { MENSAJE_PARTIDA_MAX } from "futbol-in-core/schemas";
import { HydratedDocument, InferSchemaType, model, Schema } from "mongoose";

/** Mensaje del chat de una partida. Solo lo ven sus participantes. */
const MensajeSchema = new Schema(
  {
    partidaId: { type: Schema.Types.ObjectId, ref: "Partida", required: true },
    autorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    texto: { type: String, required: true, maxlength: MENSAJE_PARTIDA_MAX },
    /** Identificador generado por el cliente: evita duplicados al reintentar el envío */
    clientId: { type: String, required: true },
    /** Retirado por moderación */
    eliminado: { type: Boolean, default: false },
    /** MongoDB borra el mensaje pasado este momento (30 días tras el fin de la partida) */
    expireAt: { type: Date, required: true },
  },
  { timestamps: true }
);

// Paginación por id dentro de una partida
MensajeSchema.index({ partidaId: 1, _id: 1 });
MensajeSchema.index({ partidaId: 1, autorId: 1, clientId: 1 }, { unique: true });
MensajeSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export type Mensaje = InferSchemaType<typeof MensajeSchema>;
export type MensajeDoc = HydratedDocument<Mensaje>;
export const MensajeModel = model<MensajeDoc>("PartidaMensaje", MensajeSchema);
