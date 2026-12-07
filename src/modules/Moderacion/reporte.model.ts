import {
  AccionReporte,
  EstadoReporte,
  MotivoReporte,
  TipoObjetivoReporte,
} from "futbol-in-core/enum";
import { TEXTO_REPORTE_MAX } from "futbol-in-core/schemas";
import { HydratedDocument, InferSchemaType, model, Schema } from "mongoose";

const ReporteSchema = new Schema(
  {
    reporterId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    targetType: {
      type: String,
      enum: Object.values(TipoObjetivoReporte),
      required: true,
    },
    /** Id de la partida, del mensaje o del usuario reportado */
    targetId: { type: Schema.Types.ObjectId, required: true },
    /** Usuario responsable del contenido reportado */
    targetUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    /** Partida a la que pertenece el contenido, si aplica */
    partidaId: { type: Schema.Types.ObjectId, ref: "Partida", default: null },
    motivo: { type: String, enum: Object.values(MotivoReporte), required: true },
    texto: { type: String, maxlength: TEXTO_REPORTE_MAX, default: null },
    /** Copia del texto reportado: los mensajes del chat caducan y se borran */
    snapshot: { type: String, default: null },
    estado: {
      type: String,
      enum: Object.values(EstadoReporte),
      default: EstadoReporte.PENDIENTE,
    },
    resolucion: {
      accion: { type: String, enum: Object.values(AccionReporte) },
      nota: { type: String },
      por: { type: Schema.Types.ObjectId, ref: "User" },
      at: { type: Date },
    },
  },
  { timestamps: true }
);

// Un usuario solo puede reportar una vez cada cosa
ReporteSchema.index(
  { reporterId: 1, targetType: 1, targetId: 1 },
  { unique: true }
);
ReporteSchema.index({ estado: 1, _id: -1 });
ReporteSchema.index({ targetType: 1, targetId: 1, estado: 1 });
ReporteSchema.index({ targetUserId: 1 });
ReporteSchema.index({ reporterId: 1, createdAt: -1 });

export type Reporte = InferSchemaType<typeof ReporteSchema>;
export type ReporteDoc = HydratedDocument<Reporte>;
export const ReporteModel = model<ReporteDoc>("Reporte", ReporteSchema);
